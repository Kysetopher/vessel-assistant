// Assistant: the local agent's chat window. A thin shell over the agent service (~/system/nixos/pkgs/agent): every
// request goes to its socket ($XDG_RUNTIME_DIR/agent.sock, JSON lines) and its event lines stream back to the page
// through a channel. The window never runs tools itself; the service runs them through agentd.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::process::Command;
use tauri::ipc::Channel;
use tauri::{Emitter, Manager};
use std::sync::Mutex;

fn runtime_dir() -> PathBuf {
    std::env::var("XDG_RUNTIME_DIR").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("/tmp"))
}

fn home() -> PathBuf {
    std::env::var("HOME").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("/"))
}

/// One request to the agent service; each event line it sends goes to `on_event`, up to its {"event": "end"}.
fn agent_run(req: Value, mut on_event: impl FnMut(Value) -> Result<(), String>) -> Result<(), String> {
    let path = std::env::var("AGENT_SOCKET").map(PathBuf::from).unwrap_or_else(|_| runtime_dir().join("agent.sock"));
    let mut s = UnixStream::connect(&path)
        .map_err(|e| format!("the agent service isn't running ({}: {e}): systemctl --user start agent", path.display()))?;
    s.write_all(format!("{req}\n").as_bytes()).map_err(|e| e.to_string())?;
    for line in BufReader::new(s).lines() {
        let line = line.map_err(|e| e.to_string())?;
        let ev: Value = serde_json::from_str(&line).map_err(|e| format!("bad line from the agent: {e}"))?;
        let end = ev["event"] == "end";
        on_event(ev)?;
        if end {
            return Ok(());
        }
    }
    Err("the agent service closed the connection".into())
}

#[tauri::command]
async fn agent(req: Value, on_event: Channel<Value>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agent_run(req, |ev| on_event.send(ev).map_err(|e| e.to_string())))
        .await
        .map_err(|e| e.to_string())?
}

fn ui_theme(args: &[&str]) -> String {
    Command::new(home().join(".local/bin/ui-theme"))
        .args(args)
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default()
}

/// The desktop-wide theme (`ui-theme`), which the page follows.
#[tauri::command]
async fn system_theme() -> String {
    let t = ui_theme(&[]);
    if t.is_empty() { "mono".into() } else { t }
}

/// The owner's own colour edits to the active theme.
#[tauri::command]
async fn theme_overrides_get() -> Value {
    serde_json::from_str(&ui_theme(&["overrides"])).unwrap_or(json!({}))
}

/// Open another app at a place (a "show me" card): only apps that take a place on their command line.
#[tauri::command]
async fn open_app(app: String, target: String) -> Result<(), String> {
    open_app_run(app, target)
}

fn open_app_run(app: String, target: String) -> Result<(), String> {
    let argv: Vec<String> = match app.as_str() {
        "settings" => vec!["settings".into(), "--page".into(), target],
        "browse" => vec!["browse".into(), target],
        // a picture a card holds (a screenshot): onto the clipboard as an image, through wl-copy (its type from the name)
        "copy" if target.starts_with('/') && std::path::Path::new(&target).is_file() => {
            let kind = match target.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
                "png" => "image/png",
                "jpg" | "jpeg" => "image/jpeg",
                "webp" => "image/webp",
                _ => return Err("only a picture can be copied".into()),
            };
            let file = std::fs::File::open(&target).map_err(|e| format!("{target}: {e}"))?;
            return Command::new("wl-copy").args(["--type", kind]).stdin(file).spawn().map(|_| ()).map_err(|e| format!("wl-copy: {e}"));
        }
        // a file a card holds (a copy, a rename): its default app, through xdg-open; only an absolute path that exists
        "file" if target.starts_with('/') && std::path::Path::new(&target).is_file() => vec!["xdg-open".into(), target],
        // a web page (a search's source, the page a browser trail ended on): the default web browser, only http(s)
        "url" if (target.starts_with("https://") || target.starts_with("http://")) && !target.chars().any(|c| c.is_whitespace() || c.is_control()) => {
            vec!["xdg-open".into(), target]
        }
        // a planner task (its id): the planner's Gantt at that task, its window brought up (places.toml)
        "planner" => vec![home().join(".local/bin/ui-window").to_string_lossy().into(), "open".into(), "planner".into(), "--at".into(), target],
        _ => return Err(format!("can't open {app} at a place yet")),
    };
    Command::new(&argv[0]).args(&argv[1..]).spawn().map(|_| ()).map_err(|e| format!("{}: {e}", argv[0]))
}

// ---- refs: look a `kind:id` up and open it (the `ref` command, ~/system/bin/ref) ----

fn ref_ok(r: &str) -> Result<(), String> {
    let (kind, id) = r.split_once(':').ok_or_else(|| format!("not a ref: {r}"))?;
    if kind.is_empty() || !kind.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') || id.is_empty() {
        return Err(format!("not a ref: {r}"));
    }
    Ok(())
}

/// `ref show kind:id`: the record as JSON (null when there is none), for the page's RefProvider.
#[tauri::command]
async fn ref_show(r: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || ref_show_run(r)).await.map_err(|e| e.to_string())?
}

fn ref_show_run(r: String) -> Result<Value, String> {
    ref_ok(&r)?;
    let out = Command::new(home().join(".local/bin/ref")).args(["show", "--json", &r]).output().map_err(|e| format!("ref: {e}"))?;
    Ok(serde_json::from_slice(&out.stdout).unwrap_or(Value::Null))
}

/// `ref open kind:id`: bring it up in the app it lives in.
#[tauri::command]
async fn ref_open(r: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || ref_open_run(r)).await.map_err(|e| e.to_string())?
}

fn ref_open_run(r: String) -> Result<(), String> {
    ref_ok(&r)?;
    Command::new(home().join(".local/bin/ref")).args(["open", &r]).spawn().map(|_| ()).map_err(|e| format!("ref: {e}"))
}

// ---- check a planner task off (a "tasks" card): the planner app's server, 127.0.0.1:8770 ----
// POST /api/personal/<id>/done {"done": …} (personal-calendar docs/architecture.md), as the owner in its change log.

fn planner_url() -> String {
    std::env::var("PLANNER_URL").unwrap_or_else(|_| "http://127.0.0.1:8770".into())
}

/// Check a planner task off (done) or back on. Errs with the planner's reason, so the card puts the check back.
#[tauri::command]
async fn planner_done(task_id: String, done: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || planner_done_run(task_id, done)).await.map_err(|e| e.to_string())?
}

fn planner_done_run(task_id: String, done: bool) -> Result<(), String> {
    if task_id.len() != 36 || !task_id.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Err(format!("not a planner task id: {task_id}"));
    }
    {
        let url = planner_url();
        let hostport = url.trim_start_matches("http://").trim_end_matches('/').to_string();
        let body = json!({ "done": done }).to_string();
        let req = format!(
            "POST /api/personal/{task_id}/done HTTP/1.1\r\nHost: {hostport}\r\nContent-Type: application/json\r\n\
             X-Planner-Actor: owner\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let addr = hostport.parse::<std::net::SocketAddr>().map_err(|e| format!("planner address {hostport}: {e}"))?;
        let mut s = std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_secs(3))
            .map_err(|_| "the planner isn't running (systemctl --user restart personal-calendar-server)".to_string())?;
        s.set_read_timeout(Some(std::time::Duration::from_secs(60))).ok();
        s.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
        let mut resp = String::new();
        s.read_to_string(&mut resp).map_err(|e| format!("no answer from the planner: {e}"))?;
        let code: u16 = resp.split_whitespace().nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
        if (200..300).contains(&code) {
            return Ok(());
        }
        let payload = resp.split("\r\n\r\n").nth(1).unwrap_or("");
        let why = serde_json::from_str::<Value>(payload).ok().and_then(|v| v["error"].as_str().map(String::from));
        Err(why.unwrap_or_else(|| format!("the planner answered {code}")))
    }
}

// ---- open at a conversation: `assistant --conversation ID` (ui-window open assistant ID, doors.toml) ----
// The first launch keeps it for the page to take (open_target); a later launch sends "open ID" to the running window's
// socket, which shows it as an "open-conversation" event.

static OPEN_AT: Mutex<Option<String>> = Mutex::new(None);

fn conversation_arg() -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    args.iter().position(|a| a == "--conversation").and_then(|i| args.get(i + 1)).cloned()
}

/// The conversation this launch was asked to open, once (the page asks when it starts).
#[tauri::command]
fn open_target() -> Option<String> {
    OPEN_AT.lock().ok()?.take()
}

fn window_socket() -> PathBuf {
    runtime_dir().join("assistant-window.sock")
}

/// `--serve`: the page's commands, as JSON lines on stdin/stdout, for glasshost's window (docs/glasshost.md): this is the
/// same backend, with no window of its own. {"id","cmd","args"} in; {"id","ok"|"error"} out, and for the agent's stream
/// {"channel","message"} lines (a Tauri Channel's messages) before its reply.
fn serve() {
    use std::io::stdin;
    let out = std::sync::Arc::new(Mutex::new(std::io::stdout()));
    let send = {
        let out = out.clone();
        move |v: Value| {
            if let Ok(mut o) = out.lock() {
                let _ = writeln!(o, "{v}");
                let _ = o.flush();
            }
        }
    };
    for line in stdin().lock().lines().map_while(Result::ok) {
        let Ok(m) = serde_json::from_str::<Value>(&line) else { continue };
        let send = send.clone();
        std::thread::spawn(move || {
            let id = m["id"].clone();
            let a = &m["args"];
            let res: Result<Value, String> = match m["cmd"].as_str().unwrap_or("") {
                "agent" => {
                    let ch = a["onEvent"].as_str().and_then(|s| s.strip_prefix("__CHANNEL__:")).and_then(|n| n.parse::<u64>().ok());
                    let mut i = 0u64;
                    let r = agent_run(a["req"].clone(), |ev| {
                        if let Some(c) = ch {
                            send(json!({ "id": id, "channel": c, "index": i, "message": ev }));
                            i += 1;
                        }
                        Ok(())
                    });
                    if let Some(c) = ch {
                        send(json!({ "id": id, "channel": c, "index": i, "end": true }));
                    }
                    r.map(|_| Value::Null)
                }
                "system_theme" => {
                    let t = ui_theme(&[]);
                    Ok(json!(if t.is_empty() { "mono".to_string() } else { t }))
                }
                "theme_overrides_get" => Ok(serde_json::from_str(&ui_theme(&["overrides"])).unwrap_or(json!({}))),
                "open_app" => open_app_run(a["app"].as_str().unwrap_or("").into(), a["target"].as_str().unwrap_or("").into()).map(|_| Value::Null),
                "ref_show" => ref_show_run(a["r"].as_str().unwrap_or("").into()),
                "ref_open" => ref_open_run(a["r"].as_str().unwrap_or("").into()).map(|_| Value::Null),
                "planner_done" => planner_done_run(a["taskId"].as_str().unwrap_or("").into(), a["done"].as_bool().unwrap_or(false)).map(|_| Value::Null),
                other => Err(format!("unknown command {other}")),
            };
            send(match res {
                Ok(v) => json!({ "id": id, "ok": v }),
                Err(e) => json!({ "id": id, "error": e }),
            });
        });
    }
}

pub fn run() {
    if std::env::args().any(|a| a == "--serve") {
        serve();
        return;
    }
    // One window: a second launch asks the running one to come forward, and exits.
    let wanted = conversation_arg();
    if let Ok(mut s) = UnixStream::connect(window_socket()) {
        let msg = wanted.map(|id| format!("open {id}")).unwrap_or_else(|| "show".into());
        let _ = s.write_all(msg.as_bytes());
        return;
    }
    *OPEN_AT.lock().unwrap() = wanted;
    tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle().clone();
            let path = window_socket();
            let _ = std::fs::remove_file(&path);
            if let Ok(listener) = UnixListener::bind(&path) {
                std::thread::spawn(move || {
                    for mut conn in listener.incoming().flatten() {
                        let mut buf = [0u8; 128];
                        let n = conn.read(&mut buf).unwrap_or(0);
                        let msg = String::from_utf8_lossy(&buf[..n]).to_string();
                        if let Some(id) = msg.strip_prefix("open ") {
                            let id: String = id.trim().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
                            let _ = handle.emit("open-conversation", id);
                        }
                        if let Some(w) = handle.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![agent, system_theme, theme_overrides_get, open_app, open_target, planner_done, ref_show, ref_open])
        .run(tauri::generate_context!())
        .expect("error while running the assistant app");
}
