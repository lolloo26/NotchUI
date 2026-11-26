use std::{thread, time::Duration};

use tauri::{Emitter, Manager};

#[cfg(target_os = "windows")]
use windows_sys::Win32::{
    Foundation::POINT,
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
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
    let monitor = window
        .primary_monitor()?
        .ok_or("primary monitor was not found")?;
    let scale_factor = monitor.scale_factor();
    let monitor_position = monitor.position();
    let monitor_size = monitor.size();
    let physical_width = (600.0 * scale_factor).round() as i32;
    let physical_height = (320.0 * scale_factor).round() as i32;
    let window_x = monitor_position.x + (monitor_size.width as i32 - physical_width) / 2;
    let window_y = monitor_position.y;

    window.set_position(tauri::PhysicalPosition::new(window_x, window_y))?;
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

    let closed_hitbox = Hitbox {
        left: monitor_position.x
            + (monitor_size.width as i32 - (190.0 * scale_factor).round() as i32) / 2,
        top: monitor_position.y + (8.0 * scale_factor).round() as i32,
        right: monitor_position.x
            + (monitor_size.width as i32 + (190.0 * scale_factor).round() as i32) / 2,
        bottom: monitor_position.y + (50.0 * scale_factor).round() as i32,
    };
    let expanded_hitbox = Hitbox {
        left: window_x,
        top: window_y,
        right: window_x + physical_width,
        bottom: window_y + physical_height,
    };
    let window_for_thread = window.clone();
    let app_handle = app.handle().clone();

    window.show()?;

    thread::spawn(move || {
        let mut expanded = false;
        loop {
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

            thread::sleep(Duration::from_millis(30));
        }
    });

    Ok(())
}
