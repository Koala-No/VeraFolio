#[cfg(target_os = "android")]
pub(crate) mod android;
#[cfg(windows)]
mod windows;

use base64::{Engine, engine::general_purpose::STANDARD};
use ring::signature::{ED25519, UnparsedPublicKey};
use semver::Version;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{AppHandle, Manager, State, async_runtime, ipc::Channel};
use tauri_plugin_http::reqwest::{Client, Response, redirect::Policy};
use uuid::Uuid;

const RELEASES: &str = "https://api.github.com/repos/Koala-No/VeraFolio/releases?per_page=30";
const DOWNLOAD: &str = "https://github.com/Koala-No/VeraFolio/releases/download";
const MANIFEST: &str = "VeraFolio-update.json";
const MAX_PACKAGE: u64 = 256 * 1024 * 1024;

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    state: String,
    size: u64,
}

#[derive(Deserialize)]
struct Envelope {
    payload: String,
    signature: String,
}

#[derive(Deserialize)]
struct Manifest {
    version: String,
    assets: HashMap<String, Package>,
}

#[derive(Clone, Deserialize)]
struct Package {
    name: String,
    size: u64,
    sha256: String,
}

#[derive(Clone)]
struct Update {
    version: String,
    target: &'static str,
    package: Package,
}

#[derive(Default)]
pub(crate) struct Updater(async_runtime::Mutex<Option<Update>>);

fn target() -> Result<&'static str, &'static str> {
    #[cfg(windows)]
    return windows::target();
    #[cfg(all(target_os = "android", target_arch = "aarch64"))]
    return Ok("android-arm64");
    #[cfg(target_os = "macos")]
    return Ok("macos-universal");
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        use tauri::utils::{config::BundleType, platform::bundle_type};
        if matches!(bundle_type(), Some(BundleType::Deb)) {
            return Ok("linux-amd64");
        }
        Err("unsupported")
    }
    #[cfg(not(any(
        windows,
        target_os = "macos",
        all(target_os = "android", target_arch = "aarch64"),
        all(target_os = "linux", target_arch = "x86_64")
    )))]
    Err("unsupported")
}

fn client() -> Result<Client, &'static str> {
    Client::builder()
        .user_agent(concat!("VeraFolio/", env!("CARGO_PKG_VERSION")))
        .https_only(true)
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(30))
        .redirect(Policy::custom(|attempt| {
            if attempt.previous().len() < 5
                && matches!(
                    attempt.url().host_str(),
                    Some(
                        "github.com"
                            | "api.github.com"
                            | "release-assets.githubusercontent.com"
                            | "objects.githubusercontent.com"
                    )
                )
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .map_err(|_| "network")
}

async fn fetch(client: &Client, url: &str, seconds: u64) -> Result<Response, &'static str> {
    let response = client
        .get(url)
        .timeout(Duration::from_secs(seconds))
        .send()
        .await
        .map_err(|_| "network")?;
    if response.status() != 200 {
        return Err("network");
    }
    Ok(response)
}

async fn metadata<T: serde::de::DeserializeOwned>(
    client: &Client,
    url: &str,
    max: usize,
) -> Result<T, &'static str> {
    let mut response = fetch(client, url, 15).await?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "network")? {
        if bytes.len() + chunk.len() > max {
            return Err("metadata");
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "metadata")
}

#[tauri::command]
pub(crate) async fn check_update(
    app: AppHandle,
    state: State<'_, Updater>,
) -> Result<Option<String>, &'static str> {
    let mut pending = state.0.try_lock().map_err(|_| "busy")?;
    let target = target()?;
    let client = client()?;
    let releases: Vec<Release> = metadata(&client, RELEASES, 4 * 1024 * 1024).await?;
    let mut versions = releases
        .into_iter()
        .filter_map(|release| {
            let version = Version::parse(release.tag_name.strip_prefix('v')?).ok()?;
            if release.draft
                || release.prerelease
                || !version.pre.is_empty()
                || !version.build.is_empty()
                || version <= app.package_info().version
            {
                return None;
            }
            Some((version, release.assets))
        })
        .collect::<Vec<_>>();
    versions.sort_unstable_by(|a, b| b.0.cmp(&a.0));
    for (version, assets) in versions {
        let version = version.to_string();
        let name = match target {
            "windows-x64-nsis" => format!("VeraFolio_{version}_x64-setup.exe"),
            "windows-x64-msi" => format!("VeraFolio_{version}_x64_en-US.msi"),
            "windows-x64-portable" => "verafolio.exe".to_owned(),
            "linux-amd64" => format!("VeraFolio_{version}_amd64.deb"),
            "macos-universal" => format!("VeraFolio_{version}_universal.dmg"),
            "android-arm64" => format!("VeraFolio_{version}_android-arm64.apk"),
            _ => return Err("unsupported"),
        };
        let Some(asset) = assets
            .iter()
            .find(|a| a.name == name && a.state == "uploaded")
        else {
            continue;
        };
        if !assets
            .iter()
            .any(|a| a.name == MANIFEST && a.state == "uploaded")
        {
            return Err("metadata");
        }
        let url = format!("{DOWNLOAD}/v{version}/{MANIFEST}");
        let envelope: Envelope = metadata(&client, &url, 65536).await?;
        let bytes = STANDARD.decode(envelope.payload).map_err(|_| "verify")?;
        let signature = STANDARD.decode(envelope.signature).map_err(|_| "verify")?;
        let key = STANDARD
            .decode(include_str!("../update.pub").trim())
            .expect("invalid update key");
        UnparsedPublicKey::new(&ED25519, key)
            .verify(&bytes, &signature)
            .map_err(|_| "verify")?;
        let mut manifest: Manifest = serde_json::from_slice(&bytes).map_err(|_| "metadata")?;
        let package = manifest.assets.remove(target).ok_or("verify")?;
        if manifest.version != version
            || package.name != name
            || package.size != asset.size
            || !(1..=MAX_PACKAGE).contains(&package.size)
        {
            return Err("verify");
        }
        *pending = Some(Update {
            version: version.clone(),
            target,
            package,
        });
        return Ok(Some(version));
    }
    *pending = None;
    Ok(None)
}

async fn download(
    update: &Update,
    path: &Path,
    progress: &Channel<u32>,
) -> Result<(), &'static str> {
    let package = &update.package;
    let url = format!("{DOWNLOAD}/v{}/{}", update.version, package.name);
    let mut response = fetch(&client()?, &url, 600).await?;
    if response
        .content_length()
        .is_some_and(|size| size != package.size)
    {
        return Err("verify");
    }
    let mut file = File::create_new(path).map_err(|_| "storage")?;
    let mut received = 0;
    let mut last = 0;
    while let Some(chunk) = response.chunk().await.map_err(|_| "network")? {
        received += chunk.len() as u64;
        if received > package.size {
            return Err("verify");
        }
        file.write_all(&chunk).map_err(|_| "storage")?;
        let percent = (received * 99 / package.size) as u32;
        if percent > last {
            progress.send(percent).map_err(|_| "install")?;
            last = percent;
        }
    }
    if received != package.size {
        return Err("verify");
    }
    file.sync_all().map_err(|_| "storage")
}

fn verify_and_install(
    app: &AppHandle,
    update: &Update,
    path: &Path,
    progress: &Channel<u32>,
) -> Result<(), &'static str> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Keep the verified file locked against writes and renames until installer launch.
        options.share_mode(1);
    }
    let mut file = options.open(path).map_err(|_| "storage")?;
    let mut digest = Sha256::new();
    let mut chunk = [0; 65536];
    loop {
        let n = file.read(&mut chunk).map_err(|_| "storage")?;
        if n == 0 {
            break;
        }
        digest.update(&chunk[..n]);
    }
    if digest
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>()
        != update.package.sha256
    {
        return Err("verify");
    }
    if target()? != update.target {
        return Err("stale");
    }
    progress.send(100).map_err(|_| "install")?;
    #[cfg(windows)]
    return windows::install(app, path, update.target);
    #[cfg(target_os = "android")]
    return android::install(app, path, update.target);
    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        // A direct HTTP download may lack Finder's quarantine flag. Require Gatekeeper approval.
        if !Command::new("/usr/sbin/spctl")
            .args(["-a", "-t", "open", "--context", "context:primary-signature"])
            .arg(path)
            .status()
            .map_err(|_| "verify")?
            .success()
        {
            return Err("verify");
        }
        if !Command::new("/usr/bin/open")
            .arg(path)
            .status()
            .map_err(|_| "install")?
            .success()
        {
            return Err("install");
        }
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        use std::process::Command;
        if Path::new("/usr/bin/pkexec").is_file() {
            let status = Command::new("/usr/bin/pkexec")
                .args(["/usr/bin/dpkg", "--install"])
                .arg(path)
                .status()
                .map_err(|_| "install")?;
            if !status.success() {
                return Err("install");
            }
            Command::new("/usr/bin/verafolio")
                .spawn()
                .map_err(|_| "install")?;
            app.exit(0);
        } else {
            if !Command::new("/usr/bin/xdg-open")
                .arg(path)
                .status()
                .map_err(|_| "install")?
                .success()
            {
                return Err("install");
            }
        }
        Ok(())
    }
    #[cfg(not(any(
        windows,
        target_os = "android",
        target_os = "linux",
        target_os = "macos"
    )))]
    Err("unsupported")
}

fn staging_directory(app: &AppHandle) -> Result<PathBuf, &'static str> {
    let root = app
        .path()
        .app_cache_dir()
        .map_err(|_| "storage")?
        .join("updates");
    fs::create_dir_all(&root).map_err(|_| "storage")?;
    // Leave files available to the OS installer even if this app exits during handoff.
    for entry in fs::read_dir(&root).map_err(|_| "storage")? {
        let entry = entry.map_err(|_| "storage")?;
        if !entry.file_type().map_err(|_| "storage")?.is_dir()
            || Uuid::parse_str(&entry.file_name().to_string_lossy()).is_err()
        {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .map_err(|_| "storage")?;
        if modified
            .elapsed()
            .is_ok_and(|age| age > Duration::from_secs(86400))
            && let Err(error) = fs::remove_dir_all(entry.path())
        {
            eprintln!("Failed to clear previous installer cache: {error}");
        }
    }
    let dir = root.join(Uuid::new_v4().to_string());
    let builder = &mut fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&dir).map_err(|_| "storage")?;
    Ok(dir)
}

#[tauri::command]
pub(crate) async fn install_update(
    app: AppHandle,
    state: State<'_, Updater>,
    version: String,
    on_progress: Channel<u32>,
) -> Result<(), &'static str> {
    let pending = state.0.try_lock().map_err(|_| "busy")?;
    let update = pending
        .as_ref()
        .filter(|u| u.version == version)
        .ok_or("stale")?;
    let dir = staging_directory(&app)?;
    let path = dir.join(&update.package.name);
    let result = match download(update, &path, &on_progress).await {
        Ok(()) => {
            let update = update.clone();
            async_runtime::spawn_blocking(move || {
                verify_and_install(&app, &update, &path, &on_progress)
            })
            .await
            .expect("installer worker failed")
        }
        Err(error) => Err(error),
    };
    if result.is_err() {
        fs::remove_dir_all(dir).map_err(|_| "storage")?;
    }
    result
}
