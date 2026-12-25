use crate::file_digest;
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

type Failure = &'static str;
type Selection = (PathBuf, String, String);
const PROBE: &str = "import sys, ast, json, operator\nassert sys.implementation.name == 'cpython' and sys.version_info >= (3, 10)\nprint(sys.version.split()[0])";
const SCRIPT: &str = include_str!("study_python.py");
const MAX_OUTPUT: u64 = 2 * 1024 * 1024;

pub fn find_interpreter(folders: &[PathBuf]) -> Option<PathBuf> {
    #[cfg(windows)]
    let names = ["python3.exe", "python.exe"];
    #[cfg(not(windows))]
    let names = ["python3", "python"];
    names
        .iter()
        .flat_map(|name| folders.iter().map(move |dir| dir.join(name)))
        .find(|p| p.is_file())
}

fn detect() -> Option<PathBuf> {
    let path = env::var_os("PATH")?;
    let folders = env::split_paths(&path).filter(|dir| dir.is_absolute());
    #[cfg(windows)]
    let folders = folders.filter(|dir| !dir.ends_with("WindowsApps"));
    #[cfg(target_os = "macos")]
    let folders = [
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]
    .into_iter()
    .chain(folders);
    find_interpreter(&folders.collect::<Vec<_>>())
}

// Only the bundled interpreter driver is executable. Study material is data on stdin.
fn execute(path: &Path, driver: &str, data: Vec<u8>) -> Result<Vec<u8>, Failure> {
    let mut command = Command::new(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .args(["-I", "-S", "-B", "-X", "utf8", "-c", driver])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "launch")?;
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let response = thread::spawn(move || {
        stdin.write_all(&data)?;
        drop(stdin);
        let mut bytes = Vec::new();
        stdout.take(MAX_OUTPUT + 1).read_to_end(&mut bytes)?;
        Ok::<_, io::Error>(bytes)
    });
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return Err("launch"),
            Ok(None) if start.elapsed() < Duration::from_secs(3) => {
                thread::sleep(Duration::from_millis(15))
            }
            _ => {
                child.kill().map_err(|_| "launch")?;
                child.wait().map_err(|_| "launch")?;
                return Err("timeout");
            }
        }
    }
    let bytes = response.join().unwrap().map_err(|_| "launch")?;
    if bytes.len() > MAX_OUTPUT as usize {
        return Err("output");
    }
    Ok(bytes)
}

fn saved(config: &Path) -> Result<Option<Selection>, Failure> {
    match fs::read(config) {
        Ok(data) => serde_json::from_slice(&data)
            .map(Some)
            .map_err(|_| "settings"),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("settings"),
    }
}

fn config(app: &AppHandle) -> Result<PathBuf, Failure> {
    let dir = app.path().app_local_data_dir().map_err(|_| "settings")?;
    Ok(dir.join("python-interpreter.json"))
}

#[tauri::command]
pub async fn python_environment(
    app: AppHandle,
    action: String,
    english: bool,
) -> Result<Option<(PathBuf, String)>, Failure> {
    let file = config(&app)?;
    let chosen = match action.as_str() {
        "current" => return Ok(saved(&file)?.map(|(path, version, _)| (path, version))),
        "clear" => {
            fs::remove_file(file).map_err(|_| "settings")?;
            return Ok(None);
        }
        "detect" => detect().ok_or("missing")?,
        "folder" | "file" => {
            let dialog = app.dialog().file();
            let folder = action == "folder";
            let Some(pick) = (if folder {
                dialog.blocking_pick_folder()
            } else {
                dialog.blocking_pick_file()
            }) else {
                return Err("cancelled");
            };
            let p = pick.into_path().map_err(|_| "missing")?;
            if folder {
                let bin = p.join(if cfg!(windows) { "Scripts" } else { "bin" });
                find_interpreter(&[p, bin]).ok_or("missing")?
            } else {
                p
            }
        }
        _ => return Err("settings"),
    };
    let name = chosen
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("missing")?;
    let base = name.strip_suffix(".exe").unwrap_or(name);
    if !matches!(base, "python" | "python3")
        && !base
            .strip_prefix("python3.")
            .is_some_and(|v| v.parse::<u8>().is_ok())
    {
        return Err("missing");
    }
    let path = chosen.canonicalize().map_err(|_| "missing")?;
    let question = if english {
        "Trust this Python interpreter? VeraFolio will start it to check its version and use it for local traces."
    } else {
        "信任此 Python 解释器吗？知隅将启动它检测版本，用于本机教学轨迹。"
    };
    if !app
        .dialog()
        .message(format!("{question}\n\n{}", path.display()))
        .buttons(MessageDialogButtons::OkCancel)
        .blocking_show()
    {
        return Err("cancelled");
    }
    let (version, hash) = probe(&path)?;
    fs::create_dir_all(file.parent().unwrap()).map_err(|_| "settings")?;
    fs::write(
        file,
        serde_json::to_vec(&(&path, &version, hash)).map_err(|_| "settings")?,
    )
    .map_err(|_| "settings")?;
    Ok(Some((path, version)))
}

pub fn probe(path: &Path) -> Result<(String, String), Failure> {
    let hash = file_digest(path).map_err(|_| "missing")?;
    let output = execute(path, PROBE, Vec::new())?;
    let version = std::str::from_utf8(&output).map_err(|_| "launch")?.trim();
    if !version.starts_with("3.") || version.len() > 32 {
        return Err("launch");
    }
    Ok((version.to_string(), hash))
}

pub fn trace(path: &Path, hash: &str, source: &str, inputs: &[i32]) -> Result<Value, Failure> {
    if source.len() > 8192 || inputs.len() > 64 {
        return Err("limit");
    }
    if file_digest(path).map_err(|_| "missing")? != hash {
        return Err("changed");
    }
    let data = json!({"source": source, "inputs": inputs})
        .to_string()
        .into_bytes();
    serde_json::from_slice(&execute(path, SCRIPT, data)?).map_err(|_| "output")
}

#[tauri::command]
pub async fn python_trace(
    app: AppHandle,
    source: String,
    inputs: Vec<i32>,
) -> Result<Value, Failure> {
    let (path, _, hash) = saved(&config(&app)?)?.ok_or("missing")?;
    tauri::async_runtime::spawn_blocking(move || trace(&path, &hash, &source, &inputs))
        .await
        .map_err(|_| "launch")?
}
