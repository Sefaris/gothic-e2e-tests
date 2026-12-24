use crate::spawn;
use std::{
    env,
    fs::File,
    io::{self, stdin, stdout, BufRead, Read, Write},
    os::windows::io::{AsRawHandle, FromRawHandle},
    thread,
};
use windows::{
    core::{Error, Result, HSTRING},
    Win32::{
        Foundation::{ERROR_PIPE_CONNECTED, HANDLE},
        Storage::FileSystem::PIPE_ACCESS_DUPLEX,
        System::{
            Pipes::{ConnectNamedPipe, CreateNamedPipeW, NAMED_PIPE_MODE},
            Threading::WaitForInputIdle,
        },
    },
};

/// Relay the game's pipe over standard input and output. Named pipes exist only
/// inside Wine, so a runner on Linux cannot open them itself.
pub fn serve(name: &str) -> Result<()> {
    let pipe = unsafe {
        let handle = CreateNamedPipeW(
            &HSTRING::from(format!(r"\\.\pipe\{name}")),
            PIPE_ACCESS_DUPLEX,
            NAMED_PIPE_MODE::default(),
            1,
            65536,
            65536,
            0,
            None,
        );
        if handle.is_invalid() {
            return Err(Error::from_thread());
        }
        File::from_raw_handle(handle.0)
    };
    thread::spawn(move || {
        if let Err(error) = unsafe { ConnectNamedPipe(HANDLE(pipe.as_raw_handle()), None) } {
            // The game may connect before this thread starts waiting.
            if error.code() != ERROR_PIPE_CONNECTED.to_hresult() {
                return;
            }
        }
        // Either side may leave at any time. Dropping the pipe makes the game exit.
        let _ = relay(pipe, stdin().lock(), stdout().lock());
    });
    Ok(())
}

/// The bridge sends one message on connection and one per command. Both directions
/// can therefore share a thread and a synchronous pipe.
fn relay(
    mut game: impl Read + Write,
    mut input: impl BufRead,
    mut output: impl Write,
) -> io::Result<()> {
    loop {
        let mut json = [0; 4];
        let mut image = [0; 4];
        game.read_exact(&mut json)?;
        game.read_exact(&mut image)?;
        output.write_all(&json)?;
        output.write_all(&image)?;
        let size = u64::from(u32::from_le_bytes(json)) + u64::from(u32::from_le_bytes(image));
        if io::copy(&mut (&mut game).take(size), &mut output)? != size {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        output.flush()?;

        let mut command = Vec::new();
        if input.read_until(b'\n', &mut command)? == 0 {
            return Ok(());
        }
        game.write_all(&command)?;
    }
}

/// Create a desktop that nobody sees. Wine shows the windows of an ordinary second
/// desktop on the user's screen. The resolution starts with "width,height".
pub fn hidden_desktop(job: HANDLE, name: &str, resolution: &str) -> Result<()> {
    let size = resolution.split(',').take(2).collect::<Vec<_>>().join("x");
    // The runner points DISPLAY at a display that is itself hidden when this is set.
    let driver = match env::var_os("GOTHIC_TEST_DISPLAY") {
        Some(_) => "x11",
        None => "null",
    };
    let line = format!("explorer.exe /desktop={name},{size},{driver}");
    let explorer = spawn(job, r"C:\windows\explorer.exe", &line, None)?;
    // A program that comes before the desktop window makes Wine start a visible explorer.
    match unsafe { WaitForInputIdle(*explorer, 10000) } {
        0 => Ok(()),
        _ => Err(Error::from_thread()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    struct Game {
        replies: Cursor<Vec<u8>>,
        commands: Vec<u8>,
    }

    impl Read for Game {
        fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
            self.replies.read(bytes)
        }
    }

    impl Write for Game {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.commands.write(bytes)
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn relays_replies_with_images_and_waits_for_a_command_after_each() {
        let replies = [&b"\x02\0\0\0\0\0\0\0{}"[..], b"\x01\0\0\0\x03\0\0\01\n\0\n"].concat();
        let mut game = Game {
            replies: Cursor::new(replies.clone()),
            commands: Vec::new(),
        };
        let mut output = Vec::new();
        relay(&mut game, &b"shot\n"[..], &mut output).unwrap();
        assert_eq!(output, replies);
        assert_eq!(game.commands, b"shot\n");

        // A game that disappears in the middle of a message must not look like a finished run.
        game.replies = Cursor::new(b"\x02\0\0\0".to_vec());
        assert!(relay(&mut game, &b""[..], &mut output).is_err());
        game.replies = Cursor::new(b"\x02\0\0\0\x03\0\0\0{}x".to_vec());
        let error = relay(&mut game, &b""[..], &mut output).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::UnexpectedEof);
    }
}
