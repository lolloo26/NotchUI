//! Effetto vetro nativo per l'isola su Windows.
//!
//! Il `backdrop-filter` CSS dentro WebView2 sfoca solo il contenuto della
//! pagina, non le finestre che stanno dietro. Qui chiediamo a Windows di
//! sfocare ciò che sta sotto la finestra (accent policy di DWM, che funziona
//! anche quando la finestra non ha il focus) e ritagliamo la finestra sulla
//! forma dell'isola, così la sfocatura compare solo sotto la pillola o il
//! pannello aperto, con la stessa animazione del CSS.

use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

use windows_sys::Win32::{
    Foundation::HWND,
    Graphics::Gdi::{CreateRoundRectRgn, DeleteObject, SetWindowRgn},
};

const WCA_ACCENT_POLICY: u32 = 19;
const ACCENT_DISABLED: u32 = 0;
const ACCENT_ENABLE_BLURBEHIND: u32 = 3;

#[repr(C)]
struct AccentPolicy {
    accent_state: u32,
    accent_flags: u32,
    gradient_color: u32,
    animation_id: u32,
}

#[repr(C)]
struct WindowCompositionAttribData {
    attribute: u32,
    data: *mut core::ffi::c_void,
    size_of_data: usize,
}

// Funzione non documentata: non è in user32.lib, quindi la colleghiamo
// direttamente dalla DLL.
#[link(name = "user32", kind = "raw-dylib")]
unsafe extern "system" {
    fn SetWindowCompositionAttribute(hwnd: HWND, data: *mut WindowCompositionAttribData) -> i32;
}

/// Il tema scelto vuole la sfocatura (temi a vetro) oppure no.
static BLUR_WANTED: AtomicBool = AtomicBool::new(false);
/// Stato della sfocatura applicato davvero alla finestra.
static BLUR_ACTIVE: AtomicBool = AtomicBool::new(false);

pub fn set_blur_wanted(enabled: bool) {
    BLUR_WANTED.store(enabled, Ordering::Release);
}

/// Windows sfoca l'intero rettangolo della finestra anche se è ritagliata,
/// quindi la sfocatura resta accesa solo con l'isola aperta e ferma (il
/// pannello copre quasi tutta la finestra); con l'isola chiusa è spenta.
pub fn sync_blur(hwnd: HWND, island_open_and_settled: bool) -> Result<(), String> {
    let desired = BLUR_WANTED.load(Ordering::Acquire) && island_open_and_settled;
    if BLUR_ACTIVE.swap(desired, Ordering::AcqRel) == desired {
        return Ok(());
    }
    set_blur(hwnd, desired)
}

/// Attiva o disattiva la sfocatura di ciò che sta dietro la finestra.
pub fn set_blur(hwnd: HWND, enabled: bool) -> Result<(), String> {
    let mut policy = AccentPolicy {
        accent_state: if enabled {
            ACCENT_ENABLE_BLURBEHIND
        } else {
            ACCENT_DISABLED
        },
        accent_flags: 0,
        gradient_color: 0,
        animation_id: 0,
    };
    let mut data = WindowCompositionAttribData {
        attribute: WCA_ACCENT_POLICY,
        data: (&raw mut policy).cast(),
        size_of_data: size_of::<AccentPolicy>(),
    };
    let result = unsafe { SetWindowCompositionAttribute(hwnd, &raw mut data) };
    if result == 0 {
        Err("Windows non ha applicato la sfocatura alla finestra.".to_string())
    } else {
        Ok(())
    }
}

/// Rettangolo arrotondato in pixel fisici, relativo all'angolo della finestra.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Shape {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    radius: f64,
}

impl Shape {
    /// Forma dell'isola come la disegna il CSS (`.island-stage` e `.island`).
    pub fn for_state(expanded: bool, window_width: f64, window_height: f64, scale: f64) -> Self {
        if expanded {
            Self {
                x: 16.0 * scale,
                y: 8.0 * scale,
                width: window_width - 32.0 * scale,
                height: window_height - 16.0 * scale,
                radius: 38.0 * scale,
            }
        } else {
            let width = 200.0 * scale;
            Self {
                x: (window_width - width) / 2.0,
                y: 8.0 * scale,
                width,
                height: 36.0 * scale,
                radius: 18.0 * scale,
            }
        }
    }

    fn rounded(self) -> [i32; 5] {
        [
            self.x.round() as i32,
            self.y.round() as i32,
            self.width.round() as i32,
            self.height.round() as i32,
            self.radius.round() as i32,
        ]
    }
}

/// Stessa molla del CSS (`--spring`): cubic-bezier(0.3, 1.08, 0.4, 1),
/// con un piccolo rimbalzo oltre la forma finale.
fn ease(progress: f64) -> f64 {
    const X1: f64 = 0.3;
    const Y1: f64 = 1.08;
    const X2: f64 = 0.4;
    const Y2: f64 = 1.0;
    let progress = progress.clamp(0.0, 1.0);
    let bezier = |t: f64, p1: f64, p2: f64| {
        let inverse = 1.0 - t;
        3.0 * inverse * inverse * t * p1 + 3.0 * inverse * t * t * p2 + t * t * t
    };
    let (mut low, mut high) = (0.0, 1.0);
    for _ in 0..24 {
        let middle = (low + high) / 2.0;
        if bezier(middle, X1, X2) < progress {
            low = middle;
        } else {
            high = middle;
        }
    }
    bezier((low + high) / 2.0, Y1, Y2)
}

fn lerp(from: f64, to: f64, amount: f64) -> f64 {
    from + (to - from) * amount
}

const WIDTH_DURATION: Duration = Duration::from_millis(480);
const HEIGHT_DURATION: Duration = Duration::from_millis(520);

/// Anima la regione della finestra tra isola chiusa e aperta.
pub struct IslandRegion {
    from: Shape,
    expanded: bool,
    started: Instant,
    applied: Option<[i32; 5]>,
}

impl IslandRegion {
    pub fn new(initial: Shape) -> Self {
        Self {
            from: initial,
            expanded: false,
            started: Instant::now() - HEIGHT_DURATION,
            applied: None,
        }
    }

    /// Avvia l'animazione verso il nuovo stato partendo dalla forma attuale.
    pub fn set_expanded(&mut self, expanded: bool, current_target: Shape) {
        if expanded == self.expanded {
            return;
        }
        self.from = self.shape_at(Instant::now(), current_target);
        self.expanded = expanded;
        self.started = Instant::now();
    }

    /// Forza la prossima `update` a riapplicare la forma (per sicurezza, se
    /// qualcun altro avesse cambiato la regione della finestra).
    pub fn invalidate(&mut self) {
        self.applied = None;
    }

    pub fn is_animating(&self) -> bool {
        self.started.elapsed() < HEIGHT_DURATION
    }

    fn shape_at(&self, now: Instant, target: Shape) -> Shape {
        let elapsed = now.saturating_duration_since(self.started).as_secs_f64();
        let horizontal = ease(elapsed / WIDTH_DURATION.as_secs_f64());
        let vertical = ease(elapsed / HEIGHT_DURATION.as_secs_f64());
        Shape {
            x: lerp(self.from.x, target.x, horizontal),
            y: lerp(self.from.y, target.y, vertical),
            width: lerp(self.from.width, target.width, horizontal),
            height: lerp(self.from.height, target.height, vertical),
            radius: lerp(self.from.radius, target.radius, horizontal),
        }
    }

    /// Applica la forma del momento; `target` è la forma finale dello stato attuale.
    pub fn update(&mut self, hwnd: HWND, target: Shape) -> Result<(), String> {
        let rounded = self.shape_at(Instant::now(), target).rounded();
        if self.applied == Some(rounded) {
            return Ok(());
        }
        let [x, y, width, height, radius] = rounded;
        unsafe {
            // +1 perché CreateRoundRectRgn esclude il bordo destro e inferiore.
            let region =
                CreateRoundRectRgn(x, y, x + width + 1, y + height + 1, radius * 2, radius * 2);
            if region.is_null() {
                return Err("Impossibile creare la forma dell'isola.".to_string());
            }
            // Se va a buon fine, Windows diventa proprietario della regione.
            if SetWindowRgn(hwnd, region, 1) == 0 {
                DeleteObject(region);
                return Err("Impossibile applicare la forma dell'isola.".to_string());
            }
        }
        self.applied = Some(rounded);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn easing_starts_and_ends_on_the_targets() {
        assert!(ease(0.0).abs() < 1e-6);
        assert!((ease(1.0) - 1.0).abs() < 1e-6);
        assert!(ease(0.5) > 0.5, "la curva rallenta verso la fine");
        let peak = (1..100).map(|step| ease(f64::from(step) / 100.0)).fold(0.0, f64::max);
        assert!(peak > 1.0 && peak < 1.05, "rimbalzo leggero: {peak}");
    }

    #[test]
    fn shapes_match_the_css_layout() {
        let closed = Shape::for_state(false, 600.0, 320.0, 1.0);
        assert_eq!(closed.rounded(), [200, 8, 200, 36, 18]);
        let open = Shape::for_state(true, 900.0, 480.0, 1.5);
        assert_eq!(open.rounded(), [24, 12, 852, 456, 57]);
    }
}
