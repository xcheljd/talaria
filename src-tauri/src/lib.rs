use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::Manager;

#[derive(Serialize, Deserialize, Default)]
struct DownloadConfig {
    download_base_dir: Option<String>,
}

/// Largest file we'll read back as a data URL. Promotion PDFs are small; this
/// is a guard against a dropped path pointing at something huge.
const MAX_READ_BYTES: u64 = 25 * 1024 * 1024; // 25 MB

/// Reject filenames that could escape the configured download directory.
fn is_safe_filename(filename: &str) -> bool {
    !filename.is_empty()
        && !filename.contains('/')
        && !filename.contains('\\')
        && !filename.contains("..")
}

/// Only PDFs may be read back as data URLs (the drag-and-drop attachment flow).
fn has_pdf_extension(path: &str) -> bool {
    path.to_lowercase().ends_with(".pdf")
}

// Commands that read, write or optimize whole files are `command(async)`: a
// plain sync command runs on the main thread and freezes the window until done.

/// Path to downloads-config.json, or None if the OS data dir can't be resolved.
fn config_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("downloads-config.json"))
}

fn load_config(app: &tauri::AppHandle) -> DownloadConfig {
    config_path(app)
        .and_then(|path| fs::read_to_string(&path).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_config(app: &tauri::AppHandle, config: &DownloadConfig) {
    let Some(path) = config_path(app) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(config) {
        let _ = fs::write(&path, json);
    }
}

#[tauri::command]
fn get_download_dir(app: tauri::AppHandle) -> String {
    load_config(&app).download_base_dir.unwrap_or_else(|| {
        dirs::download_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .to_string_lossy()
            .to_string()
    })
}

#[tauri::command]
async fn choose_download_dir(app: tauri::AppHandle) -> Result<String, String> {
    use tauri_plugin_dialog::DialogExt;

    let current = get_download_dir(app.clone());

    let folder = app
        .dialog()
        .file()
        .set_directory(&current)
        .set_title("Choose folder for email downloads")
        .blocking_pick_folder();

    match folder {
        Some(file_path) => {
            // FilePath implements Display, so we can use to_string() directly
            let path_str = file_path.to_string();
            let mut config = load_config(&app);
            config.download_base_dir = Some(path_str.clone());
            save_config(&app, &config);
            Ok(path_str)
        }
        None => Err("No folder selected".to_string()),
    }
}

/// Validate a path the webview asked us to read: it must point at an existing,
/// regular `.pdf` file. Canonicalization collapses `..` and resolves symlinks,
/// so a crafted path can't smuggle the read somewhere unexpected.
fn validate_readable_pdf(path: &str) -> Result<PathBuf, String> {
    if path.is_empty() {
        return Err("Empty path".to_string());
    }
    if !has_pdf_extension(path) {
        return Err(format!("Refusing to read non-PDF file: {path}"));
    }
    let canonical = fs::canonicalize(path).map_err(|e| format!("Failed to resolve {path}: {e}"))?;
    if !has_pdf_extension(&canonical.to_string_lossy()) {
        return Err(format!("Refusing to read non-PDF file: {path}"));
    }
    let meta = fs::metadata(&canonical).map_err(|e| format!("Failed to read {path}: {e}"))?;
    if !meta.is_file() {
        return Err(format!("Not a regular file: {path}"));
    }
    Ok(canonical)
}

/// Read a local PDF and return its contents as a base64 data URL. The path is
/// canonicalized and must resolve to an existing regular `.pdf` file under
/// `MAX_READ_BYTES`. This supports the drag-and-drop attach flow, where the
/// user supplies the file location; it does not let the webview read non-PDF
/// files or traverse via `..`/symlinks to a non-PDF target.
#[tauri::command(async)]
fn read_file_as_data_url(path: String) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};

    let canonical = validate_readable_pdf(&path)?;

    let metadata = fs::metadata(&canonical).map_err(|e| format!("Failed to read {path}: {e}"))?;
    if metadata.len() > MAX_READ_BYTES {
        return Err(format!(
            "File too large to read ({} bytes, max {MAX_READ_BYTES})",
            metadata.len()
        ));
    }

    let bytes = fs::read(&canonical).map_err(|e| format!("Failed to read {path}: {e}"))?;
    let b64 = STANDARD.encode(&bytes);
    Ok(format!("data:application/pdf;base64,{b64}"))
}

// ───────────────────────────────────────────────────────────────────────────
// Saving downloads — three commands, three deliberate modes
//
// The frontend picks one in `saveBlob` (`src/lib/file-save.ts`), driven by the
// Settings toggle **"Ask where to save each download"**
// (`StorageKeys.downloadSaveAs` = `download.saveAs`, default ON):
//
//   Ask ON, single file   -> `save_file_as`
//                            Native Save As dialog per file; the OS handles
//                            overwrite confirmation.
//   Ask ON, batch export  -> `pick_folder` ONCE, then `save_file_to_path` per
//                            file, so the user isn't prompted N times for an
//                            N-file batch (see `bulk-email-generation.ts`).
//   Ask OFF               -> `save_file_to_dir`
//                            Writes to the folder configured in Settings.
//
// The guards differ ON PURPOSE — do not "unify" them:
//
//   * `save_file_to_path` requires the directory to already exist, because it
//     came from a folder picker the user just used. Silently creating it would
//     mask a bad argument.
//   * `save_file_to_dir` creates the directory, because it comes from persisted
//     settings and may have been deleted or moved since it was chosen.
//   * `save_file_as` does NOT call `is_safe_filename`, because the user chose
//     the entire destination path through the OS dialog — there is no
//     app-supplied filename to sanitize. The other two DO validate, since the
//     app supplies the filename and it must not escape the target directory.
// ───────────────────────────────────────────────────────────────────────────

/// Open a native folder-picker dialog and return the chosen path.
/// Returns `None` if the user cancels. Does not persist any setting.
///
/// Called once before a batch export so the per-file writes that follow
/// (`save_file_to_path`) don't each prompt.
#[tauri::command]
async fn pick_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    let current = get_download_dir(app.clone());

    let folder = app
        .dialog()
        .file()
        .set_directory(&current)
        .set_title("Choose folder for downloads")
        .blocking_pick_folder();

    Ok(folder.map(|p| p.to_string()))
}

/// Save a base64-encoded blob to a caller-supplied directory — the batch path.
///
/// The directory must already exist: it is the one `pick_folder` just returned,
/// so a missing directory means a bad argument, not a first run. `filename` is
/// app-supplied and therefore validated with `is_safe_filename` so it cannot
/// escape `dir`. Returns the absolute path written.
#[tauri::command(async)]
fn save_file_to_path(dir: String, filename: String, data_base64: String) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};

    if !is_safe_filename(&filename) {
        return Err(format!("Refusing to write unsafe filename: {filename}"));
    }

    let dir_path = PathBuf::from(&dir);
    if !dir_path.is_dir() {
        return Err(format!("Not a directory: {dir}"));
    }

    let bytes = STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| format!("Invalid base64 payload: {e}"))?;

    let final_path = dir_path.join(&filename);
    fs::write(&final_path, &bytes)
        .map_err(|e| format!("Failed to write {}: {e}", final_path.display()))?;

    Ok(final_path.to_string_lossy().to_string())
}

/// Decode a base64 payload and write it to `filename` inside `dir`, creating
/// `dir` if missing. This is the file-logic body of `save_file_to_dir`
/// (extracted so the write path is unit-testable without a Tauri `AppHandle`,
/// which the command only uses to resolve the configured download dir).
/// `filename` is app-supplied and validated with `is_safe_filename` so it
/// cannot escape `dir`. Returns the absolute path written.
fn write_base64_to_dir(dir: &Path, filename: &str, data_base64: &str) -> Result<PathBuf, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};

    if !is_safe_filename(filename) {
        return Err(format!("Refusing to write unsafe filename: {filename}"));
    }

    if !dir.exists() {
        fs::create_dir_all(dir)
            .map_err(|e| format!("Failed to create directory {}: {e}", dir.display()))?;
    }

    let bytes = STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| format!("Invalid base64 payload: {e}"))?;

    let final_path = dir.join(filename);
    fs::write(&final_path, &bytes)
        .map_err(|e| format!("Failed to write {}: {e}", final_path.display()))?;

    Ok(final_path)
}

/// Save a base64-encoded blob to the configured download directory — used when
/// "Ask where to save each download" is OFF.
///
/// The directory comes from persisted settings (or the OS Downloads folder), so
/// it is created if missing: the user may have chosen it long ago and since
/// deleted or moved it. `filename` is app-supplied and validated with
/// `is_safe_filename`. Returns the absolute path written.
#[tauri::command(async)]
fn save_file_to_dir(
    app: tauri::AppHandle,
    filename: String,
    data_base64: String,
) -> Result<String, String> {
    let dir = get_download_dir(app);
    let final_path = write_base64_to_dir(Path::new(&dir), &filename, &data_base64)?;
    Ok(final_path.to_string_lossy().to_string())
}

/// Save a base64-encoded blob via a native "Save As" dialog — used for single,
/// user-initiated downloads (e.g. the PDF preview) when "Ask where to save each
/// download" is ON, where silently overwriting a same-named file would be
/// surprising.
///
/// The user chooses the destination and the OS handles overwrite confirmation,
/// so there is deliberately no `is_safe_filename` check here: `filename` is only
/// a suggested name for the dialog, not a path the app writes to unattended.
/// Returns the chosen path, or `None` if the user cancelled.
///
/// Batch exports do NOT use this — being prompted once per file would be
/// hostile. They call `pick_folder` once and then `save_file_to_path` per file.
#[tauri::command]
async fn save_file_as(
    app: tauri::AppHandle,
    filename: String,
    data_base64: String,
) -> Result<Option<String>, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use tauri_plugin_dialog::DialogExt;

    let bytes = STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| format!("Invalid base64 payload: {e}"))?;

    let start_dir = get_download_dir(app.clone());

    let chosen = app
        .dialog()
        .file()
        .set_directory(&start_dir)
        .set_file_name(&filename)
        .set_title("Save file")
        .blocking_save_file();

    match chosen {
        Some(path) => {
            let pb = path
                .into_path()
                .map_err(|e| format!("Invalid save path: {e}"))?;
            fs::write(&pb, &bytes).map_err(|e| format!("Failed to write {}: {e}", pb.display()))?;
            Ok(Some(pb.to_string_lossy().to_string()))
        }
        // User cancelled the dialog — not an error.
        None => Ok(None),
    }
}

/// picamatl settings for PDFs that travel as email attachments: smaller than the
/// library defaults, with lettering kept as sharp. Everything that matters is
/// spelled out, because picamatl may retune its defaults and presets.
fn optimize_options(
    strip_accessibility: bool,
    pack_object_streams: bool,
) -> picamatl::OptimizeOptions {
    picamatl::OptimizeOptions::default()
        .with_strip_accessibility(strip_accessibility)
        .with_pack_object_streams(pack_object_streams)
        // Photos: screen resolution. Going lower (the `email` preset's 110)
        // visibly softens product shots for little gain.
        .with_target_dpi(130.0)
        .with_jpeg_quality(72)
        // Charts and scanned text: higher, or small lettering turns to mush.
        .with_figure_dpi(195.0)
        .with_text_dpi(150.0)
        // Losslessly stored graphics may become JPEG when that is smaller.
        .with_allow_lossy_reencode(true)
        // No visible effect: tighter storage, and hidden data dropped (XMP
        // metadata, and the editable artwork design apps leave in the file).
        .with_convert_type1(true)
        .with_recompress_bitonal_images(true)
        .with_collapse_gray_images(true)
        .with_strip_metadata(true)
        .with_strip_private_data(true)
}

/// Optimize an attached PDF via picamatl, returning a (possibly smaller) base64
/// data URL.
///
/// Decodes the `data:application/pdf;base64,...` URL, downsamples
/// over-resolution embedded JPEGs (see the `picamatl` crate), and re-encodes the result.
/// On any failure — or if optimization doesn't shrink the file — the original
/// data URL is returned unchanged, so callers can use the result directly
/// without special-casing errors.
///
/// `strip_accessibility` controls whether the PDF's structure tree (the data
/// screen readers use to navigate the document semantically) is removed for
/// additional size reduction. Talaria passes `true`
/// for promotion flyers (visual documents aimed at a sighted retail audience);
/// this matches the behavior of Ghostscript's `/ebook` and `/screen` presets.
/// A library consumer of picamatl would default to `false` (accessibility-
/// preserving) and opt in deliberately.
///
/// `pack_object_streams` controls whether eligible non-stream objects are
/// packed into PDF 1.5 `ObjStm` streams for additional structural compression.
/// Talaria passes `true`.
#[tauri::command(async)]
fn picamatl_optimize(
    data_url: String,
    strip_accessibility: bool,
    pack_object_streams: bool,
) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};

    let Some(comma) = data_url.find(',') else {
        return Err("Not a data URL".to_string());
    };
    let b64 = &data_url[comma + 1..];
    let bytes = STANDARD
        .decode(b64.as_bytes())
        .map_err(|e| format!("Invalid base64 payload: {e}"))?;

    let options = optimize_options(strip_accessibility, pack_object_streams);
    let optimized = picamatl::optimize_with_options(&bytes, options);

    // Reuse the original (already-valid) data URL when nothing was saved.
    if optimized.len() >= bytes.len() {
        return Ok(data_url);
    }

    let out_b64 = STANDARD.encode(&optimized);
    Ok(format!("data:application/pdf;base64,{out_b64}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            get_download_dir,
            choose_download_dir,
            read_file_as_data_url,
            save_file_to_dir,
            save_file_to_path,
            save_file_as,
            pick_folder,
            picamatl_optimize
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    #[test]
    fn rejects_path_traversal_filenames() {
        assert!(!is_safe_filename("../secret.txt"));
        assert!(!is_safe_filename("dir/file.eml"));
        assert!(!is_safe_filename("dir\\file.eml"));
        assert!(!is_safe_filename("..\\..\\etc\\passwd"));
        assert!(!is_safe_filename(""));
    }

    #[test]
    fn accepts_plain_download_filenames() {
        assert!(is_safe_filename("promo-batch-001.eml"));
        assert!(is_safe_filename("promo-email-draft.2026-06-13.emltpl"));
        assert!(is_safe_filename("promotion-template-2026-06-13.json"));
    }

    #[test]
    fn only_pdf_paths_are_readable() {
        assert!(has_pdf_extension("/home/user/flyer.pdf"));
        assert!(has_pdf_extension("/home/user/FLYER.PDF"));
        assert!(!has_pdf_extension("/etc/passwd"));
        assert!(!has_pdf_extension("/home/user/notes.txt"));
        assert!(!has_pdf_extension("/home/user/evil.pdf.exe"));
    }

    /// Create a unique temp dir rooted under std::env::temp_dir() using the
    /// process id and current time nanos so parallel test runs don't collide.
    fn make_test_dir(label: &str) -> PathBuf {
        use std::time::{SystemTime, UNIX_EPOCH};
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .subsec_nanos();
        let dir = std::env::temp_dir().join(format!(
            "cct_test_{}_{}_{}",
            std::process::id(),
            nanos,
            label
        ));
        fs::create_dir_all(&dir).expect("failed to create test dir");
        dir
    }

    #[test]
    fn validate_readable_pdf_accepts_real_pdf() {
        let dir = make_test_dir("real_pdf");
        let file = dir.join("test.pdf");
        fs::write(&file, b"%PDF-1.4 fake").unwrap();

        let result = validate_readable_pdf(file.to_str().unwrap());
        assert!(result.is_ok(), "expected Ok, got {result:?}");
        assert!(result.unwrap().exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn validate_readable_pdf_rejects_non_pdf_extension() {
        // Non-existent path is fine — extension check happens before fs access
        let result = validate_readable_pdf("/tmp/secret_config.txt");
        assert!(result.is_err());
        let msg = result.unwrap_err();
        assert!(msg.contains("Refusing"), "unexpected error message: {msg}");
    }

    #[test]
    fn validate_readable_pdf_rejects_nonexistent_pdf() {
        let result = validate_readable_pdf("/tmp/does_not_exist_at_all_cct_test.pdf");
        assert!(result.is_err());
        // canonicalize fails for a nonexistent path
        let msg = result.unwrap_err();
        assert!(
            msg.contains("Failed to resolve"),
            "unexpected error message: {msg}"
        );
    }

    #[test]
    fn validate_readable_pdf_rejects_directory_named_pdf() {
        let dir = make_test_dir("dir_pdf");
        // Create a sub-directory whose name ends in .pdf
        let fake = dir.join("not_a_file.pdf");
        fs::create_dir_all(&fake).unwrap();

        let result = validate_readable_pdf(fake.to_str().unwrap());
        assert!(result.is_err());
        let msg = result.unwrap_err();
        assert!(
            msg.contains("Not a regular file"),
            "unexpected error message: {msg}"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn validate_readable_pdf_rejects_empty_path() {
        let result = validate_readable_pdf("");
        assert!(result.is_err());
        let msg = result.unwrap_err();
        assert!(
            msg.contains("Empty path"),
            "unexpected error message: {msg}"
        );
    }

    // ─────────────────────────────────────────────────────────────────────
    // IPC save/read/optimize command tests
    //
    // `save_file_as` (the OS Save As dialog) and `pick_folder` /
    // `choose_download_dir` (OS folder pickers) are intentionally NOT
    // unit-tested: they block on native UI dialogs. `save_file_to_dir` is
    // exercised through its extracted body `write_base64_to_dir`, since the
    // command itself only resolves the configured download dir from the
    // `AppHandle` (which would fall back to the real OS Downloads folder in a
    // unit test). All other commands take plain args and are tested directly.
    // ─────────────────────────────────────────────────────────────────────

    #[test]
    fn save_file_to_dir_writes_decoded_bytes() {
        let dir = make_test_dir("save_to_dir");
        let payload = b"%PDF-1.4 \x00\x01\xff hello save_file_to_dir";
        let b64 = base64::engine::general_purpose::STANDARD.encode(payload);

        let written = write_base64_to_dir(&dir, "out.pdf", &b64).expect("save should succeed");
        assert_eq!(written, dir.join("out.pdf"));
        assert_eq!(
            fs::read(&written).unwrap(),
            payload,
            "file contents must match decoded input"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_file_to_path_writes_decoded_bytes() {
        let dir = make_test_dir("save_to_path");
        let payload = b"batch email export contents";
        let b64 = base64::engine::general_purpose::STANDARD.encode(payload);

        let written = save_file_to_path(
            dir.to_string_lossy().to_string(),
            "out.eml".to_string(),
            b64,
        )
        .expect("save should succeed");
        assert_eq!(PathBuf::from(&written), dir.join("out.eml"));
        assert_eq!(
            fs::read(&written).unwrap(),
            payload,
            "file contents must match decoded input"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_commands_reject_unsafe_filenames() {
        let dir = make_test_dir("unsafe_filename");
        for bad in ["../escape.pdf", "dir/file.eml", r"dir\file.eml", ".."] {
            let result = save_file_to_path(
                dir.to_string_lossy().to_string(),
                bad.to_string(),
                "AAAA".to_string(),
            );
            assert!(result.is_err(), "expected {bad} to be rejected");
            let msg = result.unwrap_err();
            assert!(
                msg.contains("unsafe filename"),
                "unexpected error message: {msg}"
            );
        }

        // The extracted save_file_to_dir body enforces the same guard.
        for bad in ["../escape.pdf", "dir/file.eml", r"dir\file.eml", ".."] {
            assert!(
                write_base64_to_dir(&dir, bad, "AAAA").is_err(),
                "expected {bad} to be rejected by write_base64_to_dir"
            );
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_file_to_path_requires_existing_dir() {
        let dir = make_test_dir("missing_dir");
        let missing = dir.join("nope");

        let result = save_file_to_path(
            missing.to_string_lossy().to_string(),
            "out.eml".to_string(),
            "AAAA".to_string(),
        );
        assert!(result.is_err());
        let msg = result.unwrap_err();
        assert!(
            msg.contains("Not a directory"),
            "unexpected error message: {msg}"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_file_to_dir_creates_missing_dir() {
        let base = make_test_dir("creates_missing_dir");
        // save_file_to_dir's contract: the dir comes from persisted settings
        // and may have been deleted — it is created if missing.
        let target = base.join("nested").join("deeper");
        let payload = b"%PDF-1.4 created dir";
        let b64 = base64::engine::general_purpose::STANDARD.encode(payload);

        let written = write_base64_to_dir(&target, "out.pdf", &b64)
            .expect("save should create the missing dir and write");
        assert_eq!(written, target.join("out.pdf"));
        assert!(target.is_dir(), "missing dir should have been created");
        assert_eq!(fs::read(&written).unwrap(), payload);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn read_file_as_data_url_round_trips_pdf() {
        let dir = make_test_dir("read_roundtrip");
        let file = dir.join("flyer.pdf");
        let payload = b"%PDF-1.4 \x00\x01\xff drag-drop attach";
        fs::write(&file, payload).unwrap();

        let url =
            read_file_as_data_url(file.to_str().unwrap().to_string()).expect("read should succeed");
        let prefix = "data:application/pdf;base64,";
        assert!(url.starts_with(prefix), "unexpected data URL prefix: {url}");
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(&url.as_bytes()[prefix.len()..])
            .unwrap();
        assert_eq!(
            decoded, payload,
            "base64 round-trip must reproduce the file contents"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_file_as_data_url_rejects_over_limit_files() {
        let dir = make_test_dir("read_too_big");
        let file = dir.join("huge.pdf");
        // Sparse file: logical size exceeds MAX_READ_BYTES without allocating
        // 25MB of disk, and the size check fires before fs::read.
        let f = fs::File::create(&file).unwrap();
        f.set_len(MAX_READ_BYTES + 1).unwrap();
        drop(f);

        let result = read_file_as_data_url(file.to_str().unwrap().to_string());
        assert!(result.is_err());
        let msg = result.unwrap_err();
        assert!(
            msg.contains("File too large"),
            "unexpected error message: {msg}"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn email_settings_beat_the_defaults_and_keep_the_pages() {
        let pdf = include_bytes!("../fixtures/sample.pdf");
        let defaults = picamatl::OptimizeOptions::default()
            .with_strip_accessibility(true)
            .with_pack_object_streams(true);
        let default_len = picamatl::optimize_with_options(pdf, defaults).len();
        let ours = picamatl::optimize_with_options(pdf, optimize_options(true, true));
        assert!(ours.len() < default_len, "{} vs {default_len}", ours.len());

        let pages = |bytes: &[u8]| lopdf::Document::load_mem(bytes).unwrap().get_pages().len();
        assert_eq!(pages(&ours), pages(pdf));
    }

    #[test]
    fn email_settings_keep_lettering_sharper_than_photos() {
        let o = optimize_options(true, true);
        assert!(o.figure_dpi.unwrap() > o.target_dpi);
        assert!(o.text_dpi.unwrap() > o.target_dpi);
    }

    #[test]
    fn picamatl_optimize_passthroughs_garbage_payload() {
        // Fail-safe contract: input that decodes to bytes but isn't a real PDF
        // comes back from picamatl unchanged, so the command must return the
        // original data URL verbatim (nothing was optimized).
        let garbage = b"this is not a pdf at all";
        let b64 = base64::engine::general_purpose::STANDARD.encode(garbage);
        let data_url = format!("data:application/pdf;base64,{b64}");

        let result = picamatl_optimize(data_url.clone(), true, false);
        assert_eq!(
            result.unwrap(),
            data_url,
            "garbage input must pass through unchanged"
        );
    }
}
