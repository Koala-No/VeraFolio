use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager, ipc::Response};
use uuid::Uuid;

fn grant(app: &AppHandle, space: &str) -> io::Result<PathBuf> {
    let id = Uuid::parse_str(space).map_err(io::Error::other)?;
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(io::Error::other)?
        .join("links");
    Ok(dir.join(id.to_string()))
}

fn root(app: &AppHandle, space: &str) -> io::Result<PathBuf> {
    let path = PathBuf::from(fs::read_to_string(grant(app, space)?)?);
    if path.canonicalize()? != path {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(path)
}

#[tauri::command]
pub async fn folder_link(
    app: AppHandle,
    space: String,
    action: String,
) -> Result<Option<String>, String> {
    let link = grant(&app, &space).map_err(|e| e.to_string())?;
    match action.as_str() {
        "pick" => {
            if link.try_exists().map_err(|e| e.to_string())? {
                return Err("Already linked".into());
            }
            let Some(folder) = rfd::FileDialog::new().pick_folder() else {
                return Ok(None);
            };
            let folder = folder.canonicalize().map_err(|e| e.to_string())?;
            if folder.parent().is_none() {
                return Err("Choose a subdirectory".into());
            }
            let folder = folder.to_str().ok_or("Invalid folder")?;
            fs::create_dir_all(link.parent().unwrap()).map_err(|e| e.to_string())?;
            fs::write(&link, folder).map_err(|e| e.to_string())?;
        }
        "forget" => {
            if link.try_exists().map_err(|e| e.to_string())? {
                fs::remove_file(link).map_err(|e| e.to_string())?;
            }
            return Ok(None);
        }
        "status" => {
            if !link.try_exists().map_err(|e| e.to_string())? {
                return Ok(None);
            }
        }
        _ => return Err("Unknown action".into()),
    }
    let folder = fs::read_to_string(link).map_err(|e| e.to_string())?;
    Ok(Path::new(&folder)
        .file_name()
        .map(|s| s.to_string_lossy().into_owned()))
}

fn visible(name: &str, path: &Path) -> io::Result<bool> {
    // Hidden, system and reparse entries can expose private data outside the chosen tree.
    Ok(!name.starts_with(['.', '~'])
        && !name.contains(['/', '\\', ':'])
        && fs::symlink_metadata(path)?.file_attributes() & (0x2 | 0x4 | 0x400) == 0)
}

fn supported(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "pdf"
                    | "docx"
                    | "pptx"
                    | "xlsx"
                    | "txt"
                    | "md"
                    | "epub"
                    | "xmind"
                    | "mm"
                    | "opml"
                    | "png"
                    | "jpg"
                    | "jpeg"
                    | "webp"
            )
        })
}

fn scan(dir: &Path, prefix: &str, files: &mut Vec<(String, String)>) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| io::ErrorKind::InvalidData)?;
        if !visible(&name, &path)? {
            continue;
        }
        let relative = format!("{prefix}{name}");
        let kind = entry.file_type()?;
        if kind.is_dir() {
            scan(&path, &(relative + "/"), files)?;
        } else if kind.is_file() && supported(&path) {
            let mut hash = Sha256::new();
            let mut file = fs::File::open(path)?;
            let mut buffer = vec![0u8; 65536];
            loop {
                let count = file.read(&mut buffer)?;
                if count == 0 {
                    break;
                }
                hash.update(&buffer[..count]);
            }
            let digest = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
            files.push((relative, digest));
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn folder_scan(app: AppHandle, space: String) -> Result<Vec<(String, String)>, String> {
    let mut files = vec![];
    root(&app, &space)
        .and_then(|path| scan(&path, "", &mut files))
        .map_err(|e| e.to_string())?;
    Ok(files)
}

#[tauri::command]
pub async fn folder_file(app: AppHandle, space: String, path: String) -> Result<Response, String> {
    let dir = root(&app, &space).map_err(|e| e.to_string())?;
    let mut file = dir.clone();
    for name in path.split('/') {
        if name.is_empty() || name.starts_with('.') || name.contains([':', '\\']) {
            return Err("Invalid path".into());
        }
        file.push(name);
        if !visible(name, &file).map_err(|e| e.to_string())? {
            return Err("Hidden entry".into());
        }
    }
    if !supported(&file)
        || !file
            .canonicalize()
            .map_err(|e| e.to_string())?
            .starts_with(&dir)
    {
        return Err("Invalid source".into());
    }
    fs::read(file).map(Response::new).map_err(|e| e.to_string())
}
