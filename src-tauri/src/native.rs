//! Alles, was Fernsteuerung wie den eigenen Rechner wirken lässt:
//!  - Host: Form des Mauszeigers melden, feines Scrollen, Tasten per Scancode (Spiele)
//!  - Zuschauer: Systemtasten (Win, Alt+Tab …) abfangen und an den Host schicken
//!  - Zwischenablage (Text)
//!
//! Der Tasten-Hook läuft nur, solange jemand steuert UND unser Fenster vorn ist.

use std::sync::atomic::{AtomicI32, AtomicIsize, Ordering};
use tauri::AppHandle;

/// Fenster-Handle der Oberfläche: Ferngesteuerte Eingaben dürfen sie nie bedienen.
pub static MAIN_HWND: AtomicIsize = AtomicIsize::new(0);

/// Letzte ferngesteuerte Position. Weicht der Zeiger ab, bewegt ihn der Host selbst.
pub static LAST_X: AtomicI32 = AtomicI32::new(i32::MIN);
pub static LAST_Y: AtomicI32 = AtomicI32::new(i32::MIN);

const MAX_CLIP: usize = 256 * 1024;

#[tauri::command]
pub fn clip_read() -> Option<String> {
    let text = arboard::Clipboard::new().ok()?.get_text().ok()?;
    (text.len() <= MAX_CLIP).then_some(text)
}

#[tauri::command]
pub fn clip_write(text: String) -> Result<(), String> {
    if text.len() > MAX_CLIP {
        return Err("zu groß".into());
    }
    arboard::Clipboard::new().and_then(|mut c| c.set_text(text)).map_err(|e| e.to_string())
}

/// Systemtasten für die Dauer der Fernsteuerung an die Oberfläche umleiten.
#[tauri::command]
pub fn keys_grab(app: AppHandle, on: bool) {
    imp::grab(app, on);
}

pub use imp::{key_scan, over_own_window, own_window_focused, watch_cursor, wheel};

/// JS `KeyboardEvent.code` → Scancode (Set 1); 0xE0xx = erweiterte Taste.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn scancode(code: &str) -> Option<u16> {
    const ROWS: [(&str, u16); 4] = [("1234567890", 0x02), ("QWERTYUIOP", 0x10), ("ASDFGHJKL", 0x1e), ("ZXCVBNM", 0x2c)];
    if let Some(c) = code.strip_prefix("Key").or_else(|| code.strip_prefix("Digit")) {
        return ROWS.iter().find_map(|(row, base)| row.find(c).filter(|_| c.len() == 1).map(|i| base + i as u16));
    }
    if let Some(n) = code.strip_prefix('F').and_then(|n| n.parse::<u16>().ok()) {
        return match n {
            1..=10 => Some(0x3a + n),
            11..=12 => Some(0x4c + n),
            _ => None,
        };
    }
    Some(match code {
        "Escape" => 0x01, "Minus" => 0x0c, "Equal" => 0x0d, "Backspace" => 0x0e, "Tab" => 0x0f,
        "BracketLeft" => 0x1a, "BracketRight" => 0x1b, "Enter" => 0x1c, "ControlLeft" => 0x1d,
        "Semicolon" => 0x27, "Quote" => 0x28, "Backquote" => 0x29, "ShiftLeft" => 0x2a, "Backslash" => 0x2b,
        "Comma" => 0x33, "Period" => 0x34, "Slash" => 0x35, "ShiftRight" => 0x36, "NumpadMultiply" => 0x37,
        "AltLeft" => 0x38, "Space" => 0x39, "CapsLock" => 0x3a, "IntlBackslash" => 0x56,
        "Numpad7" => 0x47, "Numpad8" => 0x48, "Numpad9" => 0x49, "NumpadSubtract" => 0x4a,
        "Numpad4" => 0x4b, "Numpad5" => 0x4c, "Numpad6" => 0x4d, "NumpadAdd" => 0x4e,
        "Numpad1" => 0x4f, "Numpad2" => 0x50, "Numpad3" => 0x51, "Numpad0" => 0x52, "NumpadDecimal" => 0x53,
        "NumpadEnter" => 0xe01c, "ControlRight" => 0xe01d, "NumpadDivide" => 0xe035, "AltRight" => 0xe038,
        "Home" => 0xe047, "ArrowUp" => 0xe048, "PageUp" => 0xe049, "ArrowLeft" => 0xe04b, "ArrowRight" => 0xe04d,
        "End" => 0xe04f, "ArrowDown" => 0xe050, "PageDown" => 0xe051, "Insert" => 0xe052, "Delete" => 0xe053,
        "MetaLeft" => 0xe05b, "MetaRight" => 0xe05c,
        _ => return None,
    })
}

#[cfg(windows)]
mod imp {
    use super::{LAST_X, LAST_Y, MAIN_HWND};
    use serde_json::json;
    use std::ptr::null_mut;
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use std::sync::{Arc, OnceLock};
    use std::time::Duration;
    use tauri::{AppHandle, Emitter};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::*;
    use windows_sys::Win32::UI::WindowsAndMessaging::*;

    fn is_main(h: HWND) -> bool {
        let main = MAIN_HWND.load(Ordering::Relaxed);
        main != 0 && !h.is_null() && unsafe { GetAncestor(h, GA_ROOT) } as isize == main
    }

    pub fn over_own_window() -> bool {
        unsafe {
            let mut p = POINT { x: 0, y: 0 };
            GetCursorPos(&mut p) != 0 && is_main(WindowFromPoint(p))
        }
    }

    pub fn own_window_focused() -> bool {
        is_main(unsafe { GetForegroundWindow() })
    }

    /// Scrollen in Bruchteilen einer Raste (Touchpads, Präzisionsräder).
    pub fn wheel(dx: f64, dy: f64) -> bool {
        for (v, flag) in [(-dy, MOUSEEVENTF_WHEEL), (dx, MOUSEEVENTF_HWHEEL)] {
            let d = (v.clamp(-20.0, 20.0) * 120.0).round() as i32;
            if d != 0 {
                let mi = MOUSEINPUT { dx: 0, dy: 0, mouseData: d as u32, dwFlags: flag, time: 0, dwExtraInfo: 0 };
                let i = INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi } };
                unsafe { SendInput(1, &i, size_of::<INPUT>() as i32) };
            }
        }
        true
    }

    /// Taste als Scancode: die physische Taste zählt – so erwarten es Spiele.
    pub fn key_scan(code: &str, down: bool) -> bool {
        let Some(sc) = super::scancode(code) else { return false };
        let mut flags = KEYEVENTF_SCANCODE;
        if sc & 0xe000 != 0 {
            flags |= KEYEVENTF_EXTENDEDKEY;
        }
        if !down {
            flags |= KEYEVENTF_KEYUP;
        }
        let ki = KEYBDINPUT { wVk: 0, wScan: sc & 0xff, dwFlags: flags, time: 0, dwExtraInfo: 0 };
        let i = INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki } };
        unsafe { SendInput(1, &i, size_of::<INPUT>() as i32) == 1 }
    }

    /// Meldet die Zeigerform, solange ferngesteuert wird (CSS-Name → `cursor:shape`).
    pub fn watch_cursor(app: AppHandle, active: Arc<AtomicBool>) {
        std::thread::spawn(move || {
            let shapes: Vec<(isize, &str)> = [
                (IDC_ARROW, "default"), (IDC_IBEAM, "text"), (IDC_HAND, "pointer"), (IDC_WAIT, "wait"),
                (IDC_APPSTARTING, "progress"), (IDC_CROSS, "crosshair"), (IDC_SIZEWE, "ew-resize"),
                (IDC_SIZENS, "ns-resize"), (IDC_SIZENWSE, "nwse-resize"), (IDC_SIZENESW, "nesw-resize"),
                (IDC_SIZEALL, "move"), (IDC_NO, "not-allowed"), (IDC_HELP, "help"),
            ]
            .into_iter()
            .map(|(id, css)| (unsafe { LoadCursorW(null_mut(), id) } as isize, css))
            .collect();
            let mut last = "";
            let mut pos = (0, 0);
            loop {
                if !active.load(Ordering::Relaxed) {
                    last = "";
                    std::thread::sleep(Duration::from_millis(250));
                    continue;
                }
                let mut ci = CURSORINFO { cbSize: size_of::<CURSORINFO>() as u32, flags: 0, hCursor: null_mut(), ptScreenPos: POINT { x: 0, y: 0 } };
                if unsafe { GetCursorInfo(&mut ci) } != 0 {
                    let css = if ci.flags & CURSOR_SHOWING == 0 {
                        "none"
                    } else {
                        shapes.iter().find(|(h, _)| *h == ci.hCursor as isize).map_or("default", |(_, c)| c)
                    };
                    let p = (ci.ptScreenPos.x, ci.ptScreenPos.y);
                    if p != pos {
                        pos = p;
                        let own = p.0.abs_diff(LAST_X.load(Ordering::Relaxed)) > 2 || p.1.abs_diff(LAST_Y.load(Ordering::Relaxed)) > 2;
                        if own {
                            let _ = app.emit_to("main", "cursor:pos", json!({ "x": p.0, "y": p.1 }));
                        }
                    }
                    if css != last {
                        last = css;
                        let _ = app.emit_to("main", "cursor:shape", css);
                    }
                }
                std::thread::sleep(Duration::from_millis(16));
            }
        });
    }

    static APP: OnceLock<AppHandle> = OnceLock::new();
    static HOOK_THREAD: AtomicU32 = AtomicU32::new(0);

    pub fn grab(app: AppHandle, on: bool) {
        let _ = APP.set(app);
        let old = HOOK_THREAD.swap(0, Ordering::SeqCst);
        if old != 0 {
            unsafe { PostThreadMessageW(old, WM_QUIT, 0, 0) };
        }
        if !on {
            return;
        }
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || unsafe {
            // Nachrichtenschlange anlegen, bevor jemand WM_QUIT schicken kann
            let mut msg: MSG = std::mem::zeroed();
            PeekMessageW(&mut msg, null_mut(), 0, 0, PM_NOREMOVE);
            let hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(on_key), null_mut(), 0);
            let _ = tx.send(GetCurrentThreadId());
            if hook.is_null() {
                return;
            }
            while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {}
            UnhookWindowsHookEx(hook);
        });
        if let Ok(id) = rx.recv() {
            HOOK_THREAD.store(id, Ordering::SeqCst);
        }
    }

    unsafe extern "system" fn on_key(n: i32, w: WPARAM, l: LPARAM) -> LRESULT {
        if n == HC_ACTION as i32 {
            let k = &*(l as *const KBDLLHOOKSTRUCT);
            let alt = k.flags & LLKHF_ALTDOWN != 0;
            let ctrl = GetAsyncKeyState(VK_CONTROL as i32) < 0;
            let key = match k.vkCode as u16 {
                VK_LWIN | VK_RWIN => Some("Meta"),
                VK_TAB if alt => Some("Tab"),
                VK_ESCAPE if alt || ctrl => Some("Escape"),
                VK_F4 if alt => Some("F4"),
                VK_SPACE if alt => Some(" "),
                VK_SNAPSHOT => Some("PrintScreen"),
                _ => None,
            };
            // Selbst eingespeiste Tasten nie abfangen, sonst drehen sie sich im Kreis
            if let (Some(key), true, true) = (key, k.flags & LLKHF_INJECTED == 0, own_window_focused()) {
                let down = w as u32 == WM_KEYDOWN || w as u32 == WM_SYSKEYDOWN;
                if let Some(app) = APP.get() {
                    let _ = app.emit_to("main", "sys:key", json!({ "key": key, "down": down }));
                }
                return 1;
            }
        }
        CallNextHookEx(null_mut(), n, w, l)
    }
}

#[cfg(not(windows))]
mod imp {
    use std::sync::{atomic::AtomicBool, Arc};
    use tauri::AppHandle;
    pub fn over_own_window() -> bool { false }
    pub fn own_window_focused() -> bool { false }
    pub fn wheel(_: f64, _: f64) -> bool { false }
    pub fn key_scan(_: &str, _: bool) -> bool { false }
    pub fn watch_cursor(_: AppHandle, _: Arc<AtomicBool>) {}
    pub fn grab(_: AppHandle, _: bool) {}
}

/// Handle des Hauptfensters merken (siehe `MAIN_HWND`).
pub fn remember_main(win: &tauri::WebviewWindow) {
    #[cfg(windows)]
    if let Ok(h) = win.hwnd() {
        MAIN_HWND.store(h.0 as isize, Ordering::Relaxed);
    }
    #[cfg(not(windows))]
    let _ = (win, &MAIN_HWND, Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::scancode;

    #[test]
    fn scancodes() {
        assert_eq!(scancode("KeyW"), Some(0x11));
        assert_eq!(scancode("KeyM"), Some(0x32));
        assert_eq!(scancode("Digit0"), Some(0x0b));
        assert_eq!(scancode("F1"), Some(0x3b));
        assert_eq!(scancode("F12"), Some(0x58));
        assert_eq!(scancode("ArrowUp"), Some(0xe048));
        assert_eq!(scancode("Key"), None);
        assert_eq!(scancode("KeyWE"), None);
        assert_eq!(scancode("Evil"), None);
    }
}
