use serde::Serialize;
use std::path::PathBuf;
use std::process::Command;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AdbEnvironment {
    available: bool,
    adb_path: String,
    version: String,
    note: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceInfo {
    serial: String,
    state: String,
    model: String,
    product: String,
    transport_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BundledApkStatus {
    target: String,
    file_name: String,
    exists: bool,
    resolved_path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct InstallResult {
    target: String,
    package_name: String,
    apk_path: String,
    success: bool,
    summary: String,
    output: String,
    hint: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PackageDiagnosis {
    package_name: String,
    installed_on_users: Vec<i32>,
    summary_lines: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CleanupEntry {
    user_id: i32,
    success: bool,
    output: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CleanupResult {
    package_name: String,
    entries: Vec<CleanupEntry>,
}

#[derive(Debug, Clone)]
struct TargetApp {
    key: &'static str,
    file_name: &'static str,
    package_name: &'static str,
}

const TARGET_CARRIER: TargetApp = TargetApp {
    key: "carrier",
    file_name: "CarrierIMSForPixel.apk",
    package_name: "io.github.vvb2060.ims.mod",
};

const TARGET_SHIZUKU: TargetApp = TargetApp {
    key: "shizuku",
    file_name: "Shizuku.apk",
    package_name: "moe.shizuku.privileged.api",
};

fn get_target(target: &str) -> Result<TargetApp, String> {
    match target.trim().to_ascii_lowercase().as_str() {
        "carrier" => Ok(TARGET_CARRIER),
        "shizuku" => Ok(TARGET_SHIZUKU),
        _ => Err(format!("unsupported target: {target}")),
    }
}

fn run_command(program: &str, args: &[&str]) -> Result<(bool, String), String> {
    let output = Command::new(program)
        .args(args)
        .output()
        .map_err(|err| format!("failed to run '{program}': {err}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();

    let merged = if stdout.is_empty() && stderr.is_empty() {
        "".to_string()
    } else if stderr.is_empty() {
        stdout
    } else if stdout.is_empty() {
        stderr
    } else {
        format!("{stdout}\n{stderr}")
    };

    Ok((output.status.success(), merged))
}

fn resolve_adb_path() -> Result<String, String> {
    if let Ok(path) = std::env::var("ADB") {
        if !path.trim().is_empty() {
            return Ok(path);
        }
    }

    if let Ok((ok, path)) = run_command("which", &["adb"]) {
        if ok {
            let path = path.trim();
            if !path.is_empty() {
                return Ok(path.to_string());
            }
        }
    }

    let mut candidates = Vec::new();
    if let Ok(home) = std::env::var("HOME") {
        candidates.push(format!("{home}/Library/Android/sdk/platform-tools/adb"));
        candidates.push(format!("{home}/Android/Sdk/platform-tools/adb"));
    }

    for candidate in candidates {
        if std::path::Path::new(&candidate).exists() {
            return Ok(candidate);
        }
    }

    Err("adb not found. Install Android platform-tools and ensure adb is in PATH.".to_string())
}

fn adb_command(adb_path: &str, args: &[&str]) -> Result<(bool, String), String> {
    run_command(adb_path, args)
}

fn parse_devices(output: &str) -> Vec<DeviceInfo> {
    output
        .lines()
        .skip(1)
        .filter_map(|line| {
            let line = line.trim();
            if line.is_empty() {
                return None;
            }

            let columns: Vec<&str> = line.split_whitespace().collect();
            if columns.len() < 2 {
                return None;
            }

            let mut model = String::new();
            let mut product = String::new();
            let mut transport_id = String::new();

            for token in columns.iter().skip(2) {
                if let Some(v) = token.strip_prefix("model:") {
                    model = v.to_string();
                } else if let Some(v) = token.strip_prefix("product:") {
                    product = v.to_string();
                } else if let Some(v) = token.strip_prefix("transport_id:") {
                    transport_id = v.to_string();
                }
            }

            Some(DeviceInfo {
                serial: columns[0].to_string(),
                state: columns[1].to_string(),
                model,
                product,
                transport_id,
            })
        })
        .collect()
}

fn resolve_bundled_apk_path(app: &tauri::AppHandle, file_name: &str) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("apks").join(file_name));
    }

    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest_dir.join("../resources/apks").join(file_name));

    candidates.into_iter().find(|path| path.exists())
}

fn extract_failure_hint(output: &str) -> String {
    if output.contains("INSTALL_FAILED_UPDATE_INCOMPATIBLE") {
        return "安装失败：签名不一致。请先清理手机中旧签名版本（含工作资料夹/多用户）。".to_string();
    }
    if output.contains("INSTALL_FAILED_VERSION_DOWNGRADE") {
        return "安装失败：版本降级。请安装更高版本，或先卸载旧版本后重装。".to_string();
    }
    if output.contains("INSTALL_PARSE_FAILED") {
        return "安装失败：APK 解析失败，请检查 APK 文件是否完整。".to_string();
    }
    if output.contains("INSTALL_FAILED_USER_RESTRICTED") {
        return "安装失败：系统限制安装（企业策略或权限限制）。".to_string();
    }
    "安装失败，请查看输出日志。".to_string()
}

fn parse_user_ids(pm_users_output: &str) -> Vec<i32> {
    let mut result = Vec::new();
    for line in pm_users_output.lines() {
        if let Some(start) = line.find("UserInfo{") {
            let rest = &line[start + "UserInfo{".len()..];
            if let Some(colon) = rest.find(':') {
                let id = &rest[..colon];
                if let Ok(user_id) = id.trim().parse::<i32>() {
                    result.push(user_id);
                }
            }
        }
    }
    result.sort_unstable();
    result.dedup();
    result
}

#[tauri::command]
fn check_adb_environment() -> Result<AdbEnvironment, String> {
    let adb_path = resolve_adb_path()?;
    let (ok, version_out) = adb_command(&adb_path, &["version"])?;
    if !ok {
        return Err(format!("failed to execute adb version: {version_out}"));
    }

    Ok(AdbEnvironment {
        available: true,
        adb_path,
        version: version_out.lines().next().unwrap_or_default().to_string(),
        note: "ADB ready".to_string(),
    })
}

#[tauri::command]
fn list_devices() -> Result<Vec<DeviceInfo>, String> {
    let adb_path = resolve_adb_path()?;
    let (ok, output) = adb_command(&adb_path, &["devices", "-l"])?;
    if !ok {
        return Err(format!("failed to list devices: {output}"));
    }
    Ok(parse_devices(&output))
}

#[tauri::command]
fn get_bundled_apk_status(app: tauri::AppHandle) -> Vec<BundledApkStatus> {
    let targets = [TARGET_CARRIER, TARGET_SHIZUKU];
    targets
        .iter()
        .map(|target| {
            let path = resolve_bundled_apk_path(&app, target.file_name);
            BundledApkStatus {
                target: target.key.to_string(),
                file_name: target.file_name.to_string(),
                exists: path.is_some(),
                resolved_path: path
                    .map(|p| p.display().to_string())
                    .unwrap_or_else(|| "".to_string()),
            }
        })
        .collect()
}

#[tauri::command]
fn install_bundled_apk(
    app: tauri::AppHandle,
    serial: String,
    target: String,
) -> Result<InstallResult, String> {
    let target_app = get_target(&target)?;
    let adb_path = resolve_adb_path()?;

    let apk_path = resolve_bundled_apk_path(&app, target_app.file_name).ok_or_else(|| {
        format!(
            "bundled apk not found: {} (expected in desktop/resources/apks)",
            target_app.file_name
        )
    })?;

    let apk_path_text = apk_path.display().to_string();
    let (ok, output) = adb_command(
        &adb_path,
        &["-s", serial.as_str(), "install", "-r", apk_path_text.as_str()],
    )?;

    let summary = if ok {
        format!("{} 安装成功", target_app.key)
    } else {
        format!("{} 安装失败", target_app.key)
    };

    Ok(InstallResult {
        target: target_app.key.to_string(),
        package_name: target_app.package_name.to_string(),
        apk_path: apk_path_text,
        success: ok,
        summary,
        hint: if ok {
            "".to_string()
        } else {
            extract_failure_hint(&output)
        },
        output,
    })
}

#[tauri::command]
fn diagnose_package(serial: String, package_name: String) -> Result<PackageDiagnosis, String> {
    let adb_path = resolve_adb_path()?;
    let (ok, output) = adb_command(
        &adb_path,
        &["-s", serial.as_str(), "shell", "dumpsys", "package", package_name.as_str()],
    )?;
    if !ok {
        return Err(output);
    }

    let mut installed_users = Vec::new();
    let mut summary_lines = Vec::new();
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("User ") && trimmed.contains("installed=") {
            summary_lines.push(trimmed.to_string());
            if trimmed.contains("installed=true") {
                let rest = trimmed.trim_start_matches("User ");
                if let Some(colon) = rest.find(':') {
                    if let Ok(user_id) = rest[..colon].trim().parse::<i32>() {
                        installed_users.push(user_id);
                    }
                }
            }
        }
        if trimmed.starts_with("signatures=") {
            summary_lines.push(trimmed.to_string());
        }
    }

    installed_users.sort_unstable();
    installed_users.dedup();

    Ok(PackageDiagnosis {
        package_name,
        installed_on_users: installed_users,
        summary_lines,
    })
}

#[tauri::command]
fn cleanup_package_all_users(serial: String, package_name: String) -> Result<CleanupResult, String> {
    let adb_path = resolve_adb_path()?;

    let (ok, users_output) = adb_command(&adb_path, &["-s", serial.as_str(), "shell", "pm", "list", "users"])?;
    if !ok {
        return Err(format!("failed to list users: {users_output}"));
    }

    let user_ids = parse_user_ids(&users_output);
    if user_ids.is_empty() {
        return Err("no Android users found".to_string());
    }

    let mut entries = Vec::new();
    for user_id in user_ids {
        let user_id_text = user_id.to_string();
        let (success, output) = adb_command(
            &adb_path,
            &[
                "-s",
                serial.as_str(),
                "shell",
                "pm",
                "uninstall",
                "--user",
                user_id_text.as_str(),
                package_name.as_str(),
            ],
        )?;

        entries.push(CleanupEntry {
            user_id,
            success,
            output,
        });
    }

    Ok(CleanupResult {
        package_name,
        entries,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            check_adb_environment,
            list_devices,
            get_bundled_apk_status,
            install_bundled_apk,
            diagnose_package,
            cleanup_package_all_users,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
