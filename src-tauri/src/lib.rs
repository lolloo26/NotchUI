use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{
    Emitter, Manager, WebviewWindow,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
};
use tauri_plugin_autostart::ManagerExt as AutostartManagerExt;
use tauri_plugin_shell::process::CommandChild;
#[cfg(not(debug_assertions))]
use tauri_plugin_shell::{ShellExt, process::CommandEvent};

#[derive(Default)]
struct BackendProcess(Mutex<Option<CommandChild>>);

#[derive(Clone, Copy)]
enum DockEdge {
    Top,
    Bottom,
    Left,
    Right,
}

#[derive(Clone, Copy)]
struct DockPlacement {
    edge: DockEdge,
    dock_width: f64,
    dock_height: f64,
}

impl Default for DockPlacement {
    fn default() -> Self {
        Self {
            edge: DockEdge::Top,
            dock_width: 200.0,
            dock_height: 34.0,
        }
    }
}

#[derive(Default)]
struct OverlayPlacement(Mutex<DockPlacement>);

#[derive(Default)]
struct HideOnFullscreen(Arc<AtomicBool>);

#[derive(Default)]
struct HideOnMaximized(Arc<AtomicBool>);

#[cfg(target_os = "windows")]
use windows_sys::Win32::{
    Foundation::{POINT, RECT},
    Graphics::Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow},
    System::Threading::GetCurrentProcessId,
    UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON},
    UI::WindowsAndMessaging::{
        GWL_EXSTYLE, GetCursorPos, GetForegroundWindow, GetShellWindow, GetWindowLongPtrW,
        GetWindowRect, GetWindowThreadProcessId, IsZoomed, SWP_FRAMECHANGED, SWP_NOMOVE,
        SWP_NOSIZE, SWP_NOZORDER, SetWindowLongPtrW, SetWindowPos, WS_EX_TOOLWINDOW,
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

#[cfg(target_os = "windows")]
fn cursor_is_inside_overlay(
    cursor: POINT,
    expanded: bool,
    left_button_down: bool,
    pointer_started_in_hitbox: bool,
    compact_hitbox: Hitbox,
    expanded_hitbox: Hitbox,
) -> bool {
    if expanded || (left_button_down && pointer_started_in_hitbox) {
        expanded_hitbox.contains(cursor)
    } else if left_button_down {
        false
    } else {
        compact_hitbox.contains(cursor)
    }
}

#[cfg(all(test, target_os = "windows"))]
mod hitbox_tests {
    use super::{Hitbox, cursor_is_inside_overlay};
    use windows_sys::Win32::Foundation::POINT;

    fn hitboxes() -> (Hitbox, Hitbox) {
        (
            Hitbox {
                left: 200,
                top: 0,
                right: 400,
                bottom: 40,
            },
            Hitbox {
                left: 0,
                top: 0,
                right: 600,
                bottom: 320,
            },
        )
    }

    #[test]
    fn click_in_expanded_only_area_stays_click_through() {
        let (compact, expanded) = hitboxes();
        assert!(!cursor_is_inside_overlay(
            POINT { x: 300, y: 160 },
            false,
            true,
            false,
            compact,
            expanded,
        ));
    }

    #[test]
    fn drag_started_on_compact_can_reach_expanded_area() {
        let (compact, expanded) = hitboxes();
        assert!(cursor_is_inside_overlay(
            POINT { x: 300, y: 160 },
            false,
            true,
            true,
            compact,
            expanded,
        ));
    }
}

#[derive(Serialize)]
struct IslandPosition {
    x: i32,
    y: i32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IslandMonitor {
    id: String,
    name: Option<String>,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale_factor: f64,
}

#[derive(Deserialize)]
struct ShelfPathEntry {
    path: String,
}

#[tauri::command]
fn open_shelf_file(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let requested_path = PathBuf::from(&path);
    if !requested_path.is_absolute() || !requested_path.is_file() {
        return Err("The shelf item is not a file.".to_string());
    }

    let shelf_json =
        std::fs::read_to_string(shelf_state_path(&app)?).map_err(|error| error.to_string())?;
    let shelf_items: Vec<ShelfPathEntry> =
        serde_json::from_str(&shelf_json).map_err(|error| error.to_string())?;
    let is_in_shelf = shelf_items.iter().any(|item| item.path == path);
    if !is_in_shelf {
        return Err("The requested file is not in the shelf.".to_string());
    }

    tauri_plugin_opener::open_path(requested_path, None::<&str>).map_err(|error| error.to_string())
}

fn shelf_state_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    #[cfg(target_os = "windows")]
    let config_dir = match std::env::var_os("LOCALAPPDATA") {
        Some(path) => PathBuf::from(path).join("NotchUI"),
        None => app
            .path()
            .home_dir()
            .map_err(|error| error.to_string())?
            .join("AppData")
            .join("Local")
            .join("NotchUI"),
    };

    #[cfg(not(target_os = "windows"))]
    let config_dir = match std::env::var_os("XDG_CONFIG_HOME") {
        Some(path) => PathBuf::from(path).join("NotchUI"),
        None => app
            .path()
            .home_dir()
            .map_err(|error| error.to_string())?
            .join(".config")
            .join("NotchUI"),
    };

    Ok(config_dir.join("shelf.json"))
}

#[tauri::command]
fn get_island_monitors(window: WebviewWindow) -> Result<Vec<IslandMonitor>, String> {
    let monitors = window
        .available_monitors()
        .map_err(|error| error.to_string())?;
    Ok(monitors
        .into_iter()
        .map(|monitor| {
            let position = monitor.position();
            let size = monitor.size();
            IslandMonitor {
                id: format!("{}:{}", position.x, position.y),
                name: monitor.name().cloned(),
                x: position.x,
                y: position.y,
                width: size.width,
                height: size.height,
                scale_factor: monitor.scale_factor(),
            }
        })
        .collect())
}

#[tauri::command]
fn set_island_layout(
    window: WebviewWindow,
    placement: tauri::State<'_, Arc<OverlayPlacement>>,
    position: String,
    monitor: Option<String>,
    offset: f64,
    dock_height: f64,
    dock_width: f64,
) -> Result<IslandPosition, String> {
    if !offset.is_finite()
        || !(0.0..=48.0).contains(&offset)
        || !dock_height.is_finite()
        || !(34.0..=58.0).contains(&dock_height)
        || !dock_width.is_finite()
        || !(60.0..=400.0).contains(&dock_width)
    {
        return Err("Dock position or dimensions are outside the supported range.".to_string());
    }

    let edge = match position.as_str() {
        "top" => DockEdge::Top,
        "bottom" => DockEdge::Bottom,
        "left" => DockEdge::Left,
        "right" => DockEdge::Right,
        _ => return Err("Unknown dock position.".to_string()),
    };
    let monitors = window
        .available_monitors()
        .map_err(|error| error.to_string())?;
    let selected_monitor = if let Some(monitor_id) = monitor {
        monitors
            .into_iter()
            .find(|candidate| {
                let position = candidate.position();
                format!("{}:{}", position.x, position.y) == monitor_id
            })
            .ok_or_else(|| "The selected monitor is no longer available.".to_string())?
    } else {
        window
            .primary_monitor()
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "Primary monitor was not found.".to_string())?
    };

    let window_size = window.outer_size().map_err(|error| error.to_string())?;
    let monitor_position = selected_monitor.position();
    let monitor_size = selected_monitor.size();
    let scale_factor = selected_monitor.scale_factor();
    let offset = (offset * scale_factor).round() as i64;
    let window_width = i64::from(window_size.width);
    let window_height = i64::from(window_size.height);
    let monitor_width = i64::from(monitor_size.width);
    let monitor_height = i64::from(monitor_size.height);
    let (x, y) = match edge {
        DockEdge::Top => (
            i64::from(monitor_position.x) + (monitor_width - window_width) / 2,
            i64::from(monitor_position.y) + offset,
        ),
        DockEdge::Bottom => (
            i64::from(monitor_position.x) + (monitor_width - window_width) / 2,
            i64::from(monitor_position.y) + monitor_height - window_height - offset,
        ),
        DockEdge::Left => (
            i64::from(monitor_position.x) + offset,
            i64::from(monitor_position.y) + (monitor_height - window_height) / 2,
        ),
        DockEdge::Right => (
            i64::from(monitor_position.x) + monitor_width - window_width - offset,
            i64::from(monitor_position.y) + (monitor_height - window_height) / 2,
        ),
    };
    let x = i32::try_from(x).map_err(|error| error.to_string())?;
    let y = i32::try_from(y).map_err(|error| error.to_string())?;
    window
        .set_position(tauri::PhysicalPosition::new(x, y))
        .map_err(|error| error.to_string())?;
    *placement
        .0
        .lock()
        .map_err(|error| error.to_string())? = DockPlacement {
        edge,
        dock_width,
        dock_height,
    };
    read_island_position(&window)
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

#[tauri::command]
fn set_hide_on_fullscreen(state: tauri::State<'_, HideOnFullscreen>, enabled: bool) {
    state.0.store(enabled, Ordering::Release);
}

#[tauri::command]
fn set_hide_on_maximized(state: tauri::State<'_, HideOnMaximized>, enabled: bool) {
    state.0.store(enabled, Ordering::Release);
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
    let app = tauri::Builder::default()
        .manage(Arc::new(AtomicBool::new(false)))
        .manage(BackendProcess::default())
        .manage(Arc::new(OverlayPlacement::default()))
        .manage(HideOnFullscreen::default())
        .manage(HideOnMaximized::default())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            open_shelf_file,
            get_island_position,
            get_island_monitors,
            set_island_layout,
            set_island_position,
            reset_island_position,
            set_island_dragging,
            set_hide_on_fullscreen,
            set_hide_on_maximized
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

            #[cfg(target_os = "windows")]
            setup_tray(app)?;

            #[cfg(not(debug_assertions))]
            start_backend(app.handle())?;

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");
    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            stop_backend(app_handle);
        }
    });
}

#[cfg(not(debug_assertions))]
fn start_backend(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let (mut events, child) = app
        .shell()
        .sidecar("notchui-backend")?
        .set_process_group(true)
        .kill_on_drop(true)
        .spawn()?;

    let state = app.state::<BackendProcess>();
    *state
        .0
        .lock()
        .map_err(|error| std::io::Error::other(error.to_string()))? = Some(child);

    tauri::async_runtime::spawn(async move {
        while let Some(event) = events.recv().await {
            match event {
                CommandEvent::Error(error) => log::error!("Backend sidecar error: {error}"),
                CommandEvent::Terminated(status) => {
                    log::warn!("Backend sidecar terminated: {status:?}");
                }
                _ => {}
            }
        }
    });
    Ok(())
}

fn stop_backend(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<BackendProcess>() else {
        return;
    };

    match state.0.lock() {
        Ok(mut process) => {
            if let Some(child) = process.take() {
                if let Err(error) = child.kill() {
                    log::error!("Unable to stop the backend sidecar: {error}");
                }
            }
        }
        Err(error) => log::error!("Unable to access the backend process state: {error}"),
    }
}

#[cfg(target_os = "windows")]
fn setup_tray(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let show_hide = MenuItem::with_id(
        app,
        "toggle_island",
        "Mostra/Nascondi Isola",
        true,
        None::<&str>,
    )?;
    let autostart_item = CheckMenuItem::with_id(
        app,
        "toggle_autostart",
        "Avvio con Windows",
        true,
        app.autolaunch().is_enabled()?,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let exit = MenuItem::with_id(app, "exit", "Esci", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_hide, &autostart_item, &separator, &exit])?;
    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or("The default application icon is not configured.")?;
    let autostart_item_for_event = autostart_item.clone();

    TrayIconBuilder::new()
        .icon(icon)
        .tooltip("NotchUI")
        .menu(&menu)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "toggle_island" => toggle_island(app),
            "toggle_autostart" => toggle_autostart(app, &autostart_item_for_event),
            "exit" => app.exit(0),
            _ => {}
        })
        .build(app)?;

    Ok(())
}

#[cfg(target_os = "windows")]
fn toggle_island(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        log::error!("The main window is unavailable.");
        return;
    };

    match window.is_visible() {
        Ok(true) => match window.hide() {
            Ok(()) => {
                if let Err(error) = app.emit("island-visibility", false) {
                    log::error!("Unable to emit island-visibility event: {error}");
                }
            }
            Err(error) => log::error!("Unable to hide the island window: {error}"),
        },
        Ok(false) => match window.show() {
            Ok(()) => {
                if let Err(error) = app.emit("island-visibility", true) {
                    log::error!("Unable to emit island-visibility event: {error}");
                }
                if let Err(error) = window.set_focus() {
                    log::error!("Unable to focus the island window: {error}");
                }
            }
            Err(error) => log::error!("Unable to show the island window: {error}"),
        },
        Err(error) => log::error!("Unable to read island visibility: {error}"),
    }
}

#[cfg(target_os = "windows")]
fn toggle_autostart<R: tauri::Runtime>(app: &tauri::AppHandle<R>, item: &CheckMenuItem<R>) {
    let autolaunch = app.autolaunch();
    match autolaunch.is_enabled() {
        Ok(enabled) => {
            let result = if enabled {
                autolaunch.disable()
            } else {
                autolaunch.enable()
            };
            match result {
                Ok(()) => {
                    if let Err(error) = item.set_checked(!enabled) {
                        log::error!("Unable to update the autostart menu item: {error}");
                    }
                }
                Err(error) => log::error!("Unable to update Windows autostart: {error}"),
            }
        }
        Err(error) => log::error!("Unable to read Windows autostart state: {error}"),
    }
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
    let placement = app.state::<Arc<OverlayPlacement>>().inner().clone();
    let hide_on_fullscreen = app.state::<HideOnFullscreen>().0.clone();
    let hide_on_maximized = app.state::<HideOnMaximized>().0.clone();
    let own_process_id = unsafe { GetCurrentProcessId() };
    let window_for_thread = window.clone();
    let app_handle = app.handle().clone();

    window.show()?;
    if let Err(error) = app_handle.emit("island-visibility", true) {
        log::error!("Unable to emit island-visibility event: {error}");
    }

    thread::spawn(move || {
        let mut expanded = false;
        let mut left_button_was_down = false;
        let mut pointer_started_in_hitbox = false;
        let mut hidden_for_foreground_window = false;
        loop {
            let should_hide = (hide_on_fullscreen.load(Ordering::Acquire)
                && is_other_app_fullscreen(own_process_id))
                || (hide_on_maximized.load(Ordering::Acquire)
                    && is_other_app_maximized(own_process_id));
            if should_hide {
                match window_for_thread.is_visible() {
                    Ok(true) => {
                        if let Err(error) = window_for_thread.set_ignore_cursor_events(true) {
                            log::error!("Unable to disable overlay input before hiding: {error}");
                        }
                        match window_for_thread.hide() {
                            Ok(()) => {
                                hidden_for_foreground_window = true;
                                if let Err(error) = app_handle.emit("island-visibility", false) {
                                    log::error!("Unable to emit island-visibility event: {error}");
                                }
                                if expanded {
                                    expanded = false;
                                    if let Err(error) = app_handle.emit("island-state", false) {
                                        log::error!("Unable to emit island-state event: {error}");
                                    }
                                }
                            }
                            Err(error) => {
                                log::error!(
                                    "Unable to hide the island for the foreground window: {error}"
                                );
                                thread::sleep(Duration::from_millis(250));
                            }
                        }
                    }
                    Ok(false) => {}
                    Err(error) => {
                        log::warn!("Unable to read island visibility: {error}");
                    }
                }
                thread::sleep(Duration::from_millis(30));
                continue;
            }

            if hidden_for_foreground_window {
                if let Err(error) = window_for_thread.set_ignore_cursor_events(true) {
                    log::error!("Unable to restore overlay input handling: {error}");
                }
                match window_for_thread.show() {
                    Ok(()) => {
                        hidden_for_foreground_window = false;
                        if let Err(error) = app_handle.emit("island-visibility", true) {
                            log::error!("Unable to emit island-visibility event: {error}");
                        }
                    }
                    Err(error) => {
                        log::error!(
                            "Unable to restore the island after the foreground window changed: {error}"
                        );
                        thread::sleep(Duration::from_millis(250));
                        continue;
                    }
                }
            }

            let left_button_down = unsafe { GetAsyncKeyState(VK_LBUTTON as i32) } < 0;
            let left_button_pressed = left_button_down && !left_button_was_down;
            left_button_was_down = left_button_down;
            if dragging.load(Ordering::Acquire) {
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
                    let dock = match placement.0.lock() {
                        Ok(dock) => *dock,
                        Err(error) => {
                            log::error!("Unable to read dock placement: {error}");
                            thread::sleep(Duration::from_millis(30));
                            continue;
                        }
                    };
                    let closed_width = (match dock.edge {
                        DockEdge::Left | DockEdge::Right => dock.dock_height,
                        DockEdge::Top | DockEdge::Bottom => dock.dock_width,
                    } * scale_factor)
                        .round() as i32;
                    let closed_height = (match dock.edge {
                        DockEdge::Left | DockEdge::Right => dock.dock_width,
                        DockEdge::Top | DockEdge::Bottom => dock.dock_height,
                    } * scale_factor)
                        .round() as i32;
                    let closed_left = match dock.edge {
                        DockEdge::Left => position.x,
                        DockEdge::Right => position.x + window_width - closed_width,
                        DockEdge::Top | DockEdge::Bottom => {
                            position.x + (window_width - closed_width) / 2
                        }
                    };
                    let closed_top = match dock.edge {
                        DockEdge::Top => position.y,
                        DockEdge::Bottom => position.y + window_height - closed_height,
                        DockEdge::Left | DockEdge::Right => {
                            position.y + (window_height - closed_height) / 2
                        }
                    };
                    let closed_hitbox = Hitbox {
                        left: closed_left,
                        top: closed_top,
                        right: closed_left + closed_width,
                        bottom: closed_top + closed_height,
                    };
                    let expanded_hitbox = Hitbox {
                        left: position.x,
                        top: position.y,
                        right: position.x + window_width,
                        bottom: position.y + window_height,
                    };
                    let mut cursor = POINT { x: 0, y: 0 };
                    if unsafe { GetCursorPos(&mut cursor) } != 0 {
                        if left_button_pressed {
                            pointer_started_in_hitbox = if expanded {
                                expanded_hitbox.contains(cursor)
                            } else {
                                closed_hitbox.contains(cursor)
                            };
                        } else if !left_button_down {
                            pointer_started_in_hitbox = false;
                        }

                        let inside = cursor_is_inside_overlay(
                            cursor,
                            expanded,
                            left_button_down,
                            pointer_started_in_hitbox,
                            closed_hitbox,
                            expanded_hitbox,
                        );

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

#[cfg(target_os = "windows")]
fn is_other_app_fullscreen(own_process_id: u32) -> bool {
    unsafe {
        let foreground = GetForegroundWindow();
        if foreground.is_null() || foreground == GetShellWindow() {
            return false;
        }

        let mut process_id = 0;
        if GetWindowThreadProcessId(foreground, &mut process_id) == 0
            || process_id == own_process_id
        {
            return false;
        }

        let mut window_rect = RECT::default();
        if GetWindowRect(foreground, &mut window_rect) == 0 {
            return false;
        }

        let monitor = MonitorFromWindow(foreground, MONITOR_DEFAULTTONEAREST);
        if monitor.is_null() {
            return false;
        }

        let mut monitor_info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            rcMonitor: RECT::default(),
            rcWork: RECT::default(),
            dwFlags: 0,
        };
        if GetMonitorInfoW(monitor, &mut monitor_info) == 0 {
            return false;
        }

        let monitor_rect = monitor_info.rcMonitor;
        let tolerance = 2;
        window_rect.left.abs_diff(monitor_rect.left) <= tolerance
            && window_rect.top.abs_diff(monitor_rect.top) <= tolerance
            && window_rect.right.abs_diff(monitor_rect.right) <= tolerance
            && window_rect.bottom.abs_diff(monitor_rect.bottom) <= tolerance
    }
}

#[cfg(target_os = "windows")]
fn is_other_app_maximized(own_process_id: u32) -> bool {
    unsafe {
        let foreground = GetForegroundWindow();
        if foreground.is_null() || foreground == GetShellWindow() {
            return false;
        }

        let mut process_id = 0;
        if GetWindowThreadProcessId(foreground, &mut process_id) == 0
            || process_id == own_process_id
        {
            return false;
        }

        IsZoomed(foreground) != 0
    }
}
