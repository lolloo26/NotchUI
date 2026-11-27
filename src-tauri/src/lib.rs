use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};

use serde::Serialize;
use tauri::{Emitter, Manager, WebviewWindow};

#[cfg(target_os = "windows")]
use windows_sys::Win32::{
    Foundation::POINT,
    UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON},
    UI::WindowsAndMessaging::{
        GWL_EXSTYLE, GetCursorPos, GetWindowLongPtrW, SWP_FRAMECHANGED, SWP_NOMOVE, SWP_NOSIZE,
        SWP_NOZORDER, SetWindowLongPtrW, SetWindowPos, WS_EX_TOOLWINDOW,
    },
};

#[cfg(target_os = "windows")]
#[derive(Clone, Copy)]
struct Hitbox {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[cfg(target_os = "windows")]
impl Hitbox {
    fn contains(self, point: POINT) -> bool {
        point.x >= self.left && point.x < self.right && point.y >= self.top && point.y < self.bottom
    }
}

#[derive(Serialize)]
struct IslandPosition {
    x: i32,
    y: i32,
}

#[tauri::command]
fn get_island_position(window: WebviewWindow) -> Result<IslandPosition, String> {
    read_island_position(&window)
}

#[tauri::command]
fn set_island_position(window: WebviewWindow, x: i32, y: i32) -> Result<IslandPosition, String> {
    let size = window.outer_size().map_err(|error| error.to_string())?;
    let monitors = window
        .available_monitors()
        .map_err(|error| error.to_string())?;
    let target_x = i64::from(x);
    let target_y = i64::from(y);
    let target_right = target_x + i64::from(size.width);
    let target_bottom = target_y + i64::from(size.height);
    let fits_monitor = monitors.iter().any(|monitor| {
        let monitor_position = monitor.position();
        let monitor_size = monitor.size();
        target_x >= i64::from(monitor_position.x)
            && target_y >= i64::from(monitor_position.y)
            && target_right <= i64::from(monitor_position.x) + i64::from(monitor_size.width)
            && target_bottom <= i64::from(monitor_position.y) + i64::from(monitor_size.height)
    });

    let position = if fits_monitor {
        tauri::PhysicalPosition::new(x, y)
    } else {
        centered_top_position(&window)?
    };
    window
        .set_position(position)
        .map_err(|error| error.to_string())?;
    read_island_position(&window)
}

#[tauri::command]
fn reset_island_position(window: WebviewWindow) -> Result<IslandPosition, String> {
    let position = centered_top_position(&window)?;
    window
        .set_position(position)
        .map_err(|error| error.to_string())?;
    read_island_position(&window)
}

#[tauri::command]
fn set_island_dragging(state: tauri::State<'_, Arc<AtomicBool>>, dragging: bool) {
    state.inner().store(dragging, Ordering::Release);
}

fn read_island_position(window: &WebviewWindow) -> Result<IslandPosition, String> {
    let position = window.outer_position().map_err(|error| error.to_string())?;
    Ok(IslandPosition {
        x: position.x,
        y: position.y,
    })
}

fn centered_top_position(window: &WebviewWindow) -> Result<tauri::PhysicalPosition<i32>, String> {
    let monitor = window
        .primary_monitor()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "Primary monitor was not found.".to_string())?;
    let window_size = window.outer_size().map_err(|error| error.to_string())?;
    let monitor_position = monitor.position();
    let monitor_size = monitor.size();
    let x = i64::from(monitor_position.x)
        + (i64::from(monitor_size.width) - i64::from(window_size.width)) / 2;
    let x = i32::try_from(x).map_err(|error| error.to_string())?;

    Ok(tauri::PhysicalPosition::new(x, monitor_position.y))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(Arc::new(AtomicBool::new(false)))
        .invoke_handler(tauri::generate_handler![
            get_island_position,
            set_island_position,
            reset_island_position,
            set_island_dragging
        ])
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            #[cfg(target_os = "windows")]
            setup_overlay(app)?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}

#[cfg(target_os = "windows")]
fn setup_overlay(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let window = app
        .get_webview_window("main")
        .ok_or("main webview window was not created")?;
    let initial_position = centered_top_position(&window).map_err(std::io::Error::other)?;
    window.set_position(initial_position)?;
    window.set_ignore_cursor_events(true)?;

    let hwnd = window.hwnd()?;
    unsafe {
        let extended_style = GetWindowLongPtrW(hwnd.0, GWL_EXSTYLE);
        SetWindowLongPtrW(
            hwnd.0,
            GWL_EXSTYLE,
            extended_style | WS_EX_TOOLWINDOW as isize,
        );
        SetWindowPos(
            hwnd.0,
            std::ptr::null_mut(),
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOZORDER | SWP_NOSIZE,
        );
    }

    let dragging = app.state::<Arc<AtomicBool>>().inner().clone();
    let window_for_thread = window.clone();
    let app_handle = app.handle().clone();

    window.show()?;

    thread::spawn(move || {
        let mut expanded = false;
        loop {
            if dragging.load(Ordering::Acquire) {
                let left_button_down = unsafe { GetAsyncKeyState(VK_LBUTTON as i32) } < 0;
                if left_button_down {
                    thread::sleep(Duration::from_millis(30));
                    continue;
                }

                dragging.store(false, Ordering::Release);
                if let Err(error) = app_handle.emit("island-dragging", false) {
                    log::error!("Unable to emit island-dragging event: {error}");
                }
            }

            let bounds = window_for_thread
                .outer_position()
                .and_then(|position| window_for_thread.outer_size().map(|size| (position, size)))
                .and_then(|(position, size)| {
                    window_for_thread
                        .scale_factor()
                        .map(|scale_factor| (position, size, scale_factor))
                });

            match bounds {
                Ok((position, size, scale_factor)) => {
                    let window_width = size.width as i32;
                    let window_height = size.height as i32;
                    let pill_width = (200.0 * scale_factor).round() as i32;
                    let closed_hitbox = Hitbox {
                        left: position.x + (window_width - pill_width) / 2,
                        top: position.y + (8.0 * scale_factor).round() as i32,
                        right: position.x + (window_width + pill_width) / 2,
                        bottom: position.y + (42.0 * scale_factor).round() as i32,
                    };
                    let expanded_hitbox = Hitbox {
                        left: position.x,
                        top: position.y,
                        right: position.x + window_width,
                        bottom: position.y + window_height,
                    };
                    let mut cursor = POINT { x: 0, y: 0 };
                    if unsafe { GetCursorPos(&mut cursor) } != 0 {
                        let inside = if expanded {
                            expanded_hitbox.contains(cursor)
                        } else {
                            closed_hitbox.contains(cursor)
                        };

                        if inside != expanded {
                            match window_for_thread.set_ignore_cursor_events(!inside) {
                                Ok(()) => {
                                    expanded = inside;
                                    if let Err(error) = app_handle.emit("island-state", expanded) {
                                        log::error!("Unable to emit island-state event: {error}");
                                    }
                                }
                                Err(error) => {
                                    log::error!("Unable to update cursor event handling: {error}")
                                }
                            }
                        }
                    }
                }
                Err(error) => {
                    log::warn!("Unable to read island bounds for hover detection: {error}");
                }
            }

            thread::sleep(Duration::from_millis(30));
        }
    });

    Ok(())
}
