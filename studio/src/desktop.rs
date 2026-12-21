mod picker;

use std::{env, mem::size_of, process};
use windows::{
    core::{Error, Owned, Result, HSTRING, PWSTR},
    Win32::{
        Foundation::{GENERIC_ALL, WAIT_OBJECT_0},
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

fn headless_command_line(exe: &str, args: &[String]) -> Vec<u16> {
    // Both engines read the z-prefixed switches before the bridge reaches the menu.
    wide(&format!("{exe} {} -zNoSound -zNoMusic", args.join(" ")))
}

fn run_game(id: &str, engine: &str, args: &[String]) -> Result<u32> {
    let Some(exe) = executable(engine) else {
        return Ok(2);
    };
    if id.len() != 32
        || !id.bytes().all(|b| b.is_ascii_hexdigit())
        || !(1..=2).contains(&args.len())
        || !args[0].starts_with("-game:")
        || !args[0].to_ascii_lowercase().ends_with(".ini")
        || !args[0][6..]
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        || args.get(1).is_some_and(|s| {
            !s.starts_with("-zRes:") || !s[6..].bytes().all(|b| b.is_ascii_digit() || b == b',')
        })
    {
        return Ok(2);
    }
    env::set_var("GOTHIC_TEST_HEADLESS", "1");
    let desktop = format!("GothicTest-{id}");
    let mut name = wide(&desktop);
    let mut line = headless_command_line(exe, args);
    // Keep both UTF-16 buffers alive through CreateProcessW. Owned drops the job
    // and its child before the isolated desktop, even on an early return.
    unsafe {
        let _desktop = Owned::new(CreateDesktopW(
            &HSTRING::from(desktop),
            None,
            None,
            DESKTOP_CONTROL_FLAGS::default(),
            GENERIC_ALL.0,
            None,
        )?);
        let job = Owned::new(CreateJobObjectW(None, None)?);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            *job,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )?;
        let startup = STARTUPINFOW {
            cb: size_of::<STARTUPINFOW>() as u32,
            lpDesktop: PWSTR(name.as_mut_ptr()),
            ..Default::default()
        };
        let mut info = PROCESS_INFORMATION::default();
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
        if let Err(error) = AssignProcessToJobObject(*job, *child) {
            let _ = TerminateProcess(*child, 6);
            return Err(error);
        }
        if ResumeThread(*thread) == u32::MAX {
            return Err(Error::from_thread());
        }
        drop(thread);
        if WaitForSingleObject(*child, INFINITE) != WAIT_OBJECT_0 {
            return Err(Error::from_thread());
        }
        let mut code = 0;
        GetExitCodeProcess(*child, &mut code)?;
        Ok(code)
    }
}

fn main() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    if let [flag, path] = args.as_slice() {
        if flag == "--pick-folder" {
            return picker::choose(path);
        }
    }
    let id = env::var("GOTHIC_TEST_SESSION").unwrap_or_default();
    let engine = env::var("GOTHIC_TEST_ENGINE").unwrap_or_default();
    process::exit(run_game(&id, &engine, &args)? as i32);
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
            assert_eq!(headless_command_line(exe, &args), wide(&expected));
        }
    }

    #[test]
    fn only_known_engines_and_local_profile_names() {
        assert_eq!(executable("g1mod"), Some(r".\GothicMod.exe"));
        assert_eq!(executable("g2"), Some(r".\Gothic2.exe"));
        assert_eq!(executable("other.exe"), None);
        let id = "a".repeat(32);
        assert_eq!(
            run_game(&id, "g1", &["-game:../other.ini".into()]).unwrap(),
            2
        );
        assert_eq!(
            run_game(
                &id,
                "g2",
                &["-game:test.ini".into(), "-zRes:640 -other".into()]
            )
            .unwrap(),
            2
        );
        assert_eq!(run_game("", "g2", &["-game:test.ini".into()]).unwrap(), 2);
    }
}
