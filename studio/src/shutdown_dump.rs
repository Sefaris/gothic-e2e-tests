use std::{env, fs::File, os::windows::io::AsRawHandle, path::PathBuf};
use windows::{
    core::{Owned, Result, HSTRING},
    Win32::{
        Foundation::HANDLE,
        System::{
            Diagnostics::Debug::{MiniDumpNormal, MiniDumpWriteDump},
            Threading::{CreateEventW, GetProcessId, SetEvent},
        },
    },
};

pub struct ShutdownDump {
    pub request: Owned<HANDLE>,
    complete: Owned<HANDLE>,
    path: PathBuf,
}

impl ShutdownDump {
    pub fn prepare(session: &str) -> Result<Option<Self>> {
        let Some(path) = env::var_os("GOTHIC_TEST_MINIDUMP").filter(|p| !p.is_empty()) else {
            return Ok(None);
        };
        let event = |name| unsafe {
            CreateEventW(
                None,
                false,
                false,
                &HSTRING::from(format!(r"Local\{session}-{name}")),
            )
            .map(|handle| Owned::new(handle))
        };
        Ok(Some(Self {
            request: event("dump")?,
            complete: event("done")?,
            path: path.into(),
        }))
    }

    // The game's faulting thread waits here during DLL teardown. Run DbgHelp
    // out of process. The x86 exception address is in the companion record.
    pub fn capture(&self, process: HANDLE) {
        if let Ok(file) = File::create_new(&self.path) {
            let result = unsafe {
                MiniDumpWriteDump(
                    process,
                    GetProcessId(process),
                    HANDLE(file.as_raw_handle()),
                    MiniDumpNormal,
                    None,
                    None,
                    None,
                )
            };
            if result.is_err() {
                drop(file);
                let _ = std::fs::remove_file(&self.path);
            }
        }
        unsafe {
            let _ = SetEvent(*self.complete);
        }
    }
}
