use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};

#[cfg(target_os = "windows")]
mod glass;

use serde::Serialize;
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

/// Attiva o disattiva la sfocatura nativa sotto l'isola (vetro vero).
#[tauri::command]
fn set_native_blur(window: WebviewWindow, enabled: bool) -> Result<(), String> {
    // Il ciclo dell'isola applica la scelta appena l'isola è aperta e ferma.
    let _ = window;
    #[cfg(target_os = "windows")]
    glass::set_blur_wanted(enabled);
    #[cfg(not(target_os = "windows"))]
    let _ = enabled;
    Ok(())
}

/// Apre un elemento della Mensola con l'applicazione predefinita di Windows,
/// oppure lo mostra selezionato in Esplora file quando `reveal` è vero.
#[tauri::command]
fn open_shelf_item(path: String, reveal: bool) -> Result<(), String> {
    let target = std::path::Path::new(&path);
    if !target.is_absolute() {
        return Err("Il percorso deve essere assoluto.".to_string());
    }
    if !target.exists() {
        return Err("Il file non esiste più.".to_string());
    }
    open_with_explorer(target, reveal)
}

#[cfg(target_os = "windows")]
fn open_with_explorer(target: &std::path::Path, reveal: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;

    let path = target.to_string_lossy();
    if path.contains('"') {
        return Err("Percorso non valido.".to_string());
    }

    let mut command = std::process::Command::new("explorer.exe");
    if reveal {
        command.raw_arg(format!("/select,\"{path}\""));
    } else {
        command.raw_arg(format!("\"{path}\""));
    }
    // explorer.exe restituisce spesso un exit code diverso da 0 anche quando
    // riesce: basta verificare che il processo sia stato avviato.
    command
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Impossibile aprire il file: {error}"))
}

#[cfg(not(target_os = "windows"))]
fn open_with_explorer(_target: &std::path::Path, _reveal: bool) -> Result<(), String> {
    Err("L'apertura dei file è supportata solo su Windows.".to_string())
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
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .invoke_handler(tauri::generate_handler![
            get_island_position,
            set_island_position,
            reset_island_position,
            set_island_dragging,
            open_shelf_item,
            set_native_blur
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

    let result = match window.is_visible() {
        Ok(true) => window.hide(),
        Ok(false) => window.show().and_then(|()| window.set_focus()),
        Err(error) => Err(error),
    };
    if let Err(error) = result {
        log::error!("Unable to toggle the island window: {error}");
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
    // Niente set_ignore_cursor_events: rende la finestra "layered" e Windows
    // ignora il ritaglio, sfocando tutto il rettangolo. I clic fuori dall'isola
    // passano comunque alle app sotto grazie alla regione della finestra.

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

    if let Err(error) = glass::set_blur(hwnd.0, false) {
        log::warn!("Native blur unavailable: {error}");
    }
    let initial_size = window.outer_size()?;
    let initial_scale = window.scale_factor()?;
    let mut region = glass::IslandRegion::new(glass::Shape::for_state(
        false,
        f64::from(initial_size.width),
        f64::from(initial_size.height),
        initial_scale,
    ));
    if let Err(error) = region.update(
        hwnd.0,
        glass::Shape::for_state(
            false,
            f64::from(initial_size.width),
            f64::from(initial_size.height),
            initial_scale,
        ),
    ) {
        log::warn!("Unable to shape the island window: {error}");
    }

    let dragging = app.state::<Arc<AtomicBool>>().inner().clone();
    let window_for_thread = window.clone();
    let app_handle = app.handle().clone();

    window.show()?;

    thread::spawn(move || {
        let mut expanded = false;
        let mut ticks: u32 = 0;
        loop {
            ticks = ticks.wrapping_add(1);
            if ticks % 64 == 0 && !region.is_animating() {
                region.invalidate();
            }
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
                    let shape_for = |state: bool| {
                        glass::Shape::for_state(
                            state,
                            f64::from(size.width),
                            f64::from(size.height),
                            scale_factor,
                        )
                    };
                    let pill_width = (200.0 * scale_factor).round() as i32;
                    let closed_hitbox = Hitbox {
                        left: position.x + (window_width - pill_width) / 2,
                        top: position.y + (8.0 * scale_factor).round() as i32,
                        right: position.x + (window_width + pill_width) / 2,
                        bottom: position.y + (44.0 * scale_factor).round() as i32,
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
                            region.set_expanded(inside, shape_for(expanded));
                            expanded = inside;
                            if let Err(error) = app_handle.emit("island-state", expanded) {
                                log::error!("Unable to emit island-state event: {error}");
                            }
                        }
                    }

                    match window_for_thread.hwnd() {
                        Ok(hwnd) => {
                            if let Err(error) = region.update(hwnd.0, shape_for(expanded)) {
                                log::warn!("Unable to shape the island window: {error}");
                            }
                            if let Err(error) =
                                glass::sync_blur(hwnd.0, expanded && !region.is_animating())
                            {
                                log::warn!("Unable to update the native blur: {error}");
                            }
                        }
                        Err(error) => {
                            log::warn!("Unable to read the island window handle: {error}")
                        }
                    }
                }
                Err(error) => {
                    log::warn!("Unable to read island bounds for hover detection: {error}");
                }
            }

            // Durante l'animazione aggiorniamo la forma più spesso, per seguire il CSS.
            let pause = if region.is_animating() { 12 } else { 30 };
            thread::sleep(Duration::from_millis(pause));
        }
    });

    Ok(())
}
