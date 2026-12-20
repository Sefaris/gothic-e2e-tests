#![windows_subsystem = "windows"]

use std::{env, path::PathBuf};
use tao::{
    dpi::{LogicalSize, PhysicalPosition, PhysicalSize},
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::{ResizeDirection, WindowBuilder},
};
use wry::{NewWindowResponse, WebContext, WebViewBuilder};

fn studio_url(url: &str) -> bool {
    let Some((port, path)) = url
        .strip_prefix("http://127.0.0.1:")
        .and_then(|v| v.split_once('/'))
    else {
        return false;
    };
    port.parse::<u16>().is_ok_and(|value| value > 0)
        && path.len() == 37
        && path.ends_with('/')
        && path.as_bytes()[..36].iter().all(u8::is_ascii_hexdigit)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let url = env::args()
        .nth(1)
        .filter(|s| studio_url(s))
        .ok_or("Missing local Studio URL")?;
    let events = EventLoopBuilder::<String>::with_user_event().build();
    let proxy = events.create_proxy();
    let mut builder = WindowBuilder::new()
        .with_title("Gothic E2E Studio")
        .with_decorations(false)
        .with_inner_size(LogicalSize::new(1150.0, 780.0))
        .with_min_inner_size(LogicalSize::new(720.0, 520.0));
    // Leave the left side of the desktop available for the game window.
    if let Some(screen) = events.primary_monitor() {
        let origin = screen.position();
        let size = screen.size();
        let scale = screen.scale_factor();
        let width = size
            .width
            .saturating_sub(1060)
            .clamp((720.0 * scale) as u32, (1150.0 * scale) as u32);
        let height = size
            .height
            .saturating_sub((120.0 * scale) as u32)
            .min((880.0 * scale) as u32);
        let left = origin.x + size.width.saturating_sub(width + 20) as i32;
        builder = builder
            .with_inner_size(PhysicalSize::new(width, height))
            .with_position(PhysicalPosition::new(left, origin.y + 16));
    }
    let window = builder.build(&events)?;
    let dir = PathBuf::from(env::var_os("LOCALAPPDATA").ok_or("Missing LOCALAPPDATA")?)
        .join("GothicTest")
        .join("WebView");
    let mut context = WebContext::new(Some(dir));
    let local = url.clone();
    let origin = url.clone();
    let view = WebViewBuilder::new_with_web_context(&mut context)
        .with_url(&url)
        .with_initialization_script("window.gothicDesktop = true;")
        .with_ipc_handler(move |request| {
            if request.uri().to_string() == origin {
                let _ = proxy.send_event(request.body().clone());
            }
        })
        .with_navigation_handler(move |target| target.starts_with(&local))
        .with_new_window_req_handler(move |target, _| {
            if target.starts_with(&url) {
                NewWindowResponse::Allow
            } else {
                NewWindowResponse::Deny
            }
        })
        .build(&window)?;

    events.run(move |event, _, flow| {
        let _keep_alive = (&window, &view, &context);
        *flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => *flow = ControlFlow::Exit,
            Event::UserEvent(command) => match command.as_str() {
                "minimize" => window.set_minimized(true),
                "maximize" => window.set_maximized(!window.is_maximized()),
                "close" => *flow = ControlFlow::Exit,
                "drag" => {
                    let _ = window.drag_window();
                }
                edge if !window.is_maximized() => {
                    use ResizeDirection::*;
                    let direction = match edge {
                        "n" => North,
                        "s" => South,
                        "w" => West,
                        "e" => East,
                        "nw" => NorthWest,
                        "ne" => NorthEast,
                        "sw" => SouthWest,
                        "se" => SouthEast,
                        _ => return,
                    };
                    let _ = window.drag_resize_window(direction);
                }
                _ => {}
            },
            _ => {}
        }
    })
}

#[test]
fn accepts_only_local_studio_routes() {
    let token = "0123456789abcdef0123456789abcdef0000";
    assert!(studio_url(&format!("http://127.0.0.1:53112/{token}/")));
    assert!(!studio_url(&format!("http://127.0.0.1:80@other/{token}/")));
    assert!(!studio_url("http://127.0.0.1:53112/"));
}
