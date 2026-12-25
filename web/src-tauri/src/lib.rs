use sqlx::{
    SqlitePool,
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
};
use std::{io, path::Path};
use tauri::{AppHandle, Manager};
use tauri_plugin_sql::{DbInstances, DbPool};

pub mod blobs;
#[cfg(windows)]
mod folders;
#[cfg(desktop)]
pub mod study_python;
mod updates;

#[cfg(desktop)]
fn file_digest(path: &Path) -> io::Result<String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;

    let mut hash = Sha256::new();
    let mut file = std::fs::File::open(path)?;
    let mut buffer = vec![0u8; 65536];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

#[derive(Debug)]
pub enum VaultError {
    MultipleDatabases,
    MissingDatabase,
    MismatchedAttachments,
    Io(io::Error),
    Sql(sqlx::Error),
}

impl VaultError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::MultipleDatabases => "multiple_databases",
            Self::MissingDatabase => "missing_database",
            Self::MismatchedAttachments => "mismatched_attachments",
            Self::Io(_) | Self::Sql(_) => "unavailable",
        }
    }
}

impl From<io::Error> for VaultError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

impl From<sqlx::Error> for VaultError {
    fn from(error: sqlx::Error) -> Self {
        Self::Sql(error)
    }
}

pub async fn open_vault(dir: &Path) -> Result<SqlitePool, VaultError> {
    std::fs::create_dir_all(dir)?;
    let current = dir.join("verafolio.db");
    let previous = dir.join("openmind.db");
    let path = match (previous.try_exists()?, current.try_exists()?) {
        (true, true) => return Err(VaultError::MultipleDatabases),
        (false, false) if dir.join("blobs").try_exists()? => {
            return Err(VaultError::MissingDatabase);
        }
        (true, false) => previous,
        _ => current,
    };
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true);
    // Keep trigger replacement on one connection so CREATE sees the schema after DROP.
    let db = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await?;
    blobs::migrate(&db).await?;
    Ok(db)
}

// Keep the plugin restricted to this pool. The WebView cannot request arbitrary paths.
#[tauri::command]
async fn connect_vault(app: AppHandle) -> Result<(), &'static str> {
    let dir = app.path().app_config_dir().map_err(|_| "unavailable")?;
    let pool = open_vault(&dir).await.map_err(|e| e.code())?;
    app.state::<DbInstances>()
        .0
        .write()
        .await
        .insert("sqlite:verafolio.db".into(), DbPool::Sqlite(pool));
    Ok(())
}

async fn vault_pool(app: &AppHandle) -> SqlitePool {
    let state = app.state::<DbInstances>();
    let pools = state.0.read().await;
    let DbPool::Sqlite(pool) = &pools["sqlite:verafolio.db"];
    pool.clone()
}

#[tauri::command]
async fn commit_vault(app: AppHandle, batch: serde_json::Value) -> Result<(), String> {
    blobs::commit(&vault_pool(&app).await, batch)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn read_blob(app: AppHandle, hash: String) -> Result<String, String> {
    blobs::read(&vault_pool(&app).await, &hash)
        .await
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(any(windows, target_os = "macos"))]
    let context = {
        let mut context = context;
        context.config_mut().app.windows[0].transparent = true;
        context
    };
    let builder = tauri::Builder::default()
        .manage(updates::Updater::default())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_sql::Builder::default().build());
    #[cfg(target_os = "android")]
    let builder = builder.plugin(updates::android::plugin());
    #[cfg(any(windows, target_os = "macos"))]
    let builder = builder.setup(|app| {
        let window = app.get_webview_window("main").expect("main window");
        #[cfg(windows)]
        let effect = window_vibrancy::apply_mica(&window, Some(false))
            .or_else(|_| window_vibrancy::apply_acrylic(&window, Some((230, 241, 250, 160))));
        #[cfg(target_os = "macos")]
        let effect = window_vibrancy::apply_vibrancy(
            &window,
            window_vibrancy::NSVisualEffectMaterial::Sidebar,
            None,
            None,
        );
        if let Err(error) = effect {
            eprintln!("Using a solid desktop backdrop: {error}");
            window.set_background_color(Some(tauri::window::Color(234, 241, 247, 255)))?;
        }
        Ok(())
    });
    builder
        .invoke_handler(tauri::generate_handler![
            updates::check_update,
            updates::install_update,
            connect_vault,
            commit_vault,
            read_blob,
            #[cfg(desktop)]
            study_python::python_environment,
            #[cfg(desktop)]
            study_python::python_trace,
            #[cfg(windows)]
            folders::folder_link,
            #[cfg(windows)]
            folders::folder_scan,
            #[cfg(windows)]
            folders::folder_file,
        ])
        .run(context)
        .expect("failed to launch VeraFolio");
}
