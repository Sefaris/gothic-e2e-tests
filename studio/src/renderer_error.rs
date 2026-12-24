//! Detect a fatal LegacyAltRenderer dialog only on our private desktop.
//! Never dismiss dialogs on the interactive desktop or read other apps' UI.
use windows::{
    core::BOOL,
    Win32::{
        Foundation::{HWND, LPARAM, WPARAM},
        System::StationsAndDesktops::{EnumDesktopWindows, HDESK},
        UI::WindowsAndMessaging::{
            EnumChildWindows, GetClassNameW, GetWindowTextW, GetWindowThreadProcessId,
            SendMessageTimeoutW, SMTO_ABORTIFHUNG, WM_GETTEXT,
        },
    },
};

pub const DEVICE_ERROR: u32 = 0x475401;
pub const LIBRARY_ERROR: u32 = 0x475402;

fn classify(text: &str) -> Option<u32> {
    if text == "Failed to create Direct3D9 Device Context." {
        Some(DEVICE_ERROR)
    } else if ["Failed to load DXVK ", "Failed to load D3D9onGL "]
        .iter()
        .any(|prefix| text.starts_with(prefix))
    {
        Some(LIBRARY_ERROR)
    } else {
        None
    }
}

struct Search {
    pid: u32,
    code: Option<u32>,
}

unsafe extern "system" fn read_label(window: HWND, data: LPARAM) -> BOOL {
    let mut buffer = [0u16; 256];
    let mut length = 0;
    let ok = SendMessageTimeoutW(
        window,
        WM_GETTEXT,
        WPARAM(buffer.len()),
        LPARAM(buffer.as_mut_ptr() as isize),
        SMTO_ABORTIFHUNG,
        100,
        Some(&mut length),
    );
    if ok.0 != 0 && length < buffer.len() {
        let search = &mut *(data.0 as *mut Search);
        search.code = classify(&String::from_utf16_lossy(&buffer[..length]));
        return BOOL::from(search.code.is_none());
    }
    BOOL::from(true)
}

unsafe extern "system" fn visit(window: HWND, data: LPARAM) -> BOOL {
    let search = data.0 as *mut Search;
    let mut pid = 0;
    GetWindowThreadProcessId(window, Some(&mut pid));
    if pid != (*search).pid {
        return BOOL::from(true);
    }
    let mut text = [0u16; 64];
    let n = GetClassNameW(window, &mut text) as usize;
    if text[..n].iter().copied().eq("#32770".encode_utf16()) {
        let n = GetWindowTextW(window, &mut text) as usize;
        if text[..n].iter().copied().eq("Fatal Error".encode_utf16()) {
            let _ = EnumChildWindows(Some(window), Some(read_label), data);
        }
    }
    BOOL::from((*search).code.is_none())
}

pub fn detect(desktop: HDESK, pid: u32) -> Option<u32> {
    // Both enumerations are synchronous. Search outlives every callback.
    let mut search = Search { pid, code: None };
    unsafe {
        let _ = EnumDesktopWindows(Some(desktop), Some(visit), LPARAM(&raw mut search as isize));
    }
    search.code
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_known_renderer_errors_stop_the_child() {
        assert_eq!(
            classify("Failed to create Direct3D9 Device Context."),
            Some(DEVICE_ERROR)
        );
        assert_eq!(
            classify("Failed to load DXVK - Vulkan unavailable."),
            Some(LIBRARY_ERROR)
        );
        assert_eq!(classify("OK"), None);
        assert_eq!(classify("Unrelated dialog"), None);
    }
}
