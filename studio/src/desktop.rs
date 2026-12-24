mod picker;
mod wine;

use std::{env, mem::size_of, process};
use windows::{
    core::{Error, Owned, Result, HSTRING, PWSTR},
    Win32::{
        Foundation::{GENERIC_ALL, HANDLE, WAIT_OBJECT_0},
        System::{
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
                SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            },
            StationsAndDesktops::{CreateDesktopW, DESKTOP_CONTROL_FLAGS},
            Threading::{
                CreateProcessW, GetExitCodeProcess, ResumeThread, TerminateProcess,
                WaitForSingleObject, CREATE_SUSPENDED, INFINITE, PROCESS_INFORMATION, STARTUPINFOW,
            },
        },
    },
};

fn executable(engine: &str) -> Option<&'static str> {
    match engine {
        "g1" => Some(r".\Gothic.exe"),
        "g1mod" => Some(r".\GothicMod.exe"),
        "g2" => Some(r".\Gothic2.exe"),
        _ => None,
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn command_line(exe: &str, args: &[String], headed: bool) -> String {
    // Both engines read the z-prefixed switches before the bridge reaches the menu.
    let silence = if headed { "" } else { " -zNoSound -zNoMusic" };
    format!("{exe} {}{silence}", args.join(" "))
}

/// Start a program inside the job, so that neither can outlive this helper.
fn spawn(job: HANDLE, exe: &str, line: &str, desktop: Option<&str>) -> Result<Owned<HANDLE>> {
    // Keep both UTF-16 buffers alive through CreateProcessW.
    let mut line = wide(line);
    let mut desktop = desktop.map(wide);
    let startup = STARTUPINFOW {
        cb: size_of::<STARTUPINFOW>() as u32,
        lpDesktop: desktop
            .as_mut()
            .map_or(PWSTR::null(), |name| PWSTR(name.as_mut_ptr())),
        ..Default::default()
    };
    let mut info = PROCESS_INFORMATION::default();
    unsafe {
        CreateProcessW(
            &HSTRING::from(exe),
            Some(PWSTR(line.as_mut_ptr())),
            None,
            None,
            false,
            CREATE_SUSPENDED,
            None,
            None,
            &startup,
            &mut info,
        )?;
        let child = Owned::new(info.hProcess);
        let thread = Owned::new(info.hThread);
        if let Err(error) = AssignProcessToJobObject(job, *child) {
            let _ = TerminateProcess(*child, 6);
            return Err(error);
        }
        if ResumeThread(*thread) == u32::MAX {
            return Err(Error::from_thread());
        }
        Ok(child)
    }
}

fn run_game(id: &str, engine: &str, args: &[String], in_wine: bool) -> Result<u32> {
    let Some(exe) = executable(engine) else {
        return Ok(2);
    };
    if id.len() != 32
        || !id.bytes().all(|b| b.is_ascii_hexdigit())
        || !(1..=3).contains(&args.len())
        || !args[0].starts_with("-game:")
        || !args[0].to_ascii_lowercase().ends_with(".ini")
        || !args[0][6..]
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        || args.get(1).is_some_and(|s| {
            !s.starts_with("-zRes:") || !s[6..].bytes().all(|b| b.is_ascii_digit() || b == b',')
        })
        || args.get(2).is_some_and(|s| s != "-zwindow")
    {
        return Ok(2);
    }
    let headed = args.len() == 3;
    let name = format!("GothicTest-{id}");
    if !headed {
        env::set_var("GOTHIC_TEST_HEADLESS", "1");
    }
    if in_wine {
        wine::serve(&name)?;
    }
    // Owned drops the job and its children before the isolated desktop, even on an early return.
    unsafe {
        let _desktop = if headed || in_wine {
            None
        } else {
            Some(Owned::new(CreateDesktopW(
                &HSTRING::from(&name),
                None,
                None,
                DESKTOP_CONTROL_FLAGS::default(),
                GENERIC_ALL.0,
                None,
            )?))
        };
        let job = Owned::new(CreateJobObjectW(None, None)?);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            *job,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )?;
        if in_wine && !headed {
            let resolution = args.get(1).map_or("640,480", |s| &s[6..]);
            wine::hidden_desktop(*job, &name, resolution)?;
        }
        let line = command_line(exe, args, headed);
        let child = spawn(*job, exe, &line, (!headed).then_some(&name))?;
        if WaitForSingleObject(*child, INFINITE) != WAIT_OBJECT_0 {
            return Err(Error::from_thread());
        }
        let mut code = 0;
        GetExitCodeProcess(*child, &mut code)?;
        Ok(code)
    }
}

fn main() -> Result<()> {
    let mut args: Vec<_> = env::args().skip(1).collect();
    if let [flag, path] = args.as_slice() {
        if flag == "--pick-folder" {
            return picker::choose(path);
        }
    }
    let id = env::var("GOTHIC_TEST_SESSION").unwrap_or_default();
    let engine = env::var("GOTHIC_TEST_ENGINE").unwrap_or_default();
    let in_wine = args.first().is_some_and(|flag| flag == "--wine");
    if in_wine {
        args.remove(0);
    }
    let code = run_game(&id, &engine, &args, in_wine)?;
    // Linux keeps the low byte of an exit code, which can turn a crash into success.
    process::exit(if in_wine { code.min(255) } else { code } as i32);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disables_effects_and_music_at_engine_startup() {
        let args = ["-game:GothicGame.ini".into(), "-zRes:640,480,32".into()];
        for engine in ["g1", "g1mod", "g2"] {
            let exe = executable(engine).unwrap();
            let expected =
                format!("{exe} -game:GothicGame.ini -zRes:640,480,32 -zNoSound -zNoMusic");
            assert_eq!(command_line(exe, &args, false), expected);
        }
        let args = ["-game:GothicGame.ini".into(), "-zwindow".into()];
        assert!(!command_line("Gothic2.exe", &args, true).contains("-zNoSound"));
    }

    #[test]
    fn only_known_engines_and_local_profile_names() {
        assert_eq!(executable("g1mod"), Some(r".\GothicMod.exe"));
        assert_eq!(executable("g2"), Some(r".\Gothic2.exe"));
        assert_eq!(executable("other.exe"), None);
        let id = "a".repeat(32);
        assert_eq!(
            run_game(&id, "g1", &["-game:../other.ini".into()], false).unwrap(),
            2
        );
        assert_eq!(
            run_game(
                &id,
                "g2",
                &["-game:test.ini".into(), "-zRes:640 -other".into()],
                false
            )
            .unwrap(),
            2
        );
        assert_eq!(
            run_game("", "g2", &["-game:test.ini".into()], false).unwrap(),
            2
        );
    }
}
