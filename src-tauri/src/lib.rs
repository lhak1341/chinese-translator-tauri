// Dictionary commands module
mod backups;
mod book_commands;
mod book_index;
mod candidate_finder_commands;
mod chapter_outline_commands;
mod dictionary_commands;
mod poison_report;
pub mod book_loader;
pub mod candidate_finder;
pub mod chapter_outline;
pub mod engine;
pub mod engine_index;
mod webview_diagnostics;
pub mod word_counts;

use book_commands::BookCache;
use candidate_finder_commands::CandidateRuns;
use engine_index::EngineIndex;
use tauri_plugin_clipboard_manager::ClipboardExt;

// Clipboard command - read text from clipboard
#[tauri::command]
async fn read_clipboard(app: tauri::AppHandle) -> Result<String, String> {
    app.clipboard()
        .read_text()
        .map_err(|_| "Failed to read clipboard".to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        // Initialize plugins
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        // Reader: one decoded book at a time (see book_commands.rs)
        .manage(BookCache::new())
        // Candidate finder: cancel flags of the runs in flight
        .manage(CandidateRuns::new())
        // Native engine: the index every translation reads (see engine_index.rs)
        .manage(std::sync::Arc::new(EngineIndex::default()))
        // CODE REVIEW FIX (CRITICAL-2): Setup hook to initialize AppHandle for event emission
        .setup(|app| {
            poison_report::init_app_handle(app.handle().clone());
            webview_diagnostics::record_launch(app);
            Ok(())
        })
        // Register all commands
        .invoke_handler(tauri::generate_handler![
            read_clipboard,
            dictionary_commands::open_dictionary_folder,
            dictionary_commands::list_proper_nouns_dictionaries,
            dictionary_commands::list_fiction_pattern_dictionaries,
            dictionary_commands::create_proper_nouns_dictionary,
            dictionary_commands::create_structural_patterns_dictionary,
            dictionary_commands::create_fiction_dictionary_pair,
            dictionary_commands::rename_proper_nouns_dictionary,
            dictionary_commands::save_dictionary,
            dictionary_commands::load_dictionaries_parallel,
            dictionary_commands::load_configuration,
            dictionary_commands::save_configuration,
            dictionary_commands::load_appearance_settings,
            dictionary_commands::save_appearance_settings,
            dictionary_commands::load_transform_rules,
            dictionary_commands::save_transform_rules,
            dictionary_commands::load_book_records,
            dictionary_commands::save_book_records,
            dictionary_commands::load_intentional_marks,
            dictionary_commands::save_intentional_marks,
            dictionary_commands::export_dictionaries,
            dictionary_commands::import_dictionaries,
            backups::back_up_dictionaries,
            backups::list_backups,
            backups::preview_backup,
            backups::restore_backup,
            book_commands::scan_library,
            book_commands::open_book,
            book_commands::read_book_lines,
            book_commands::fingerprint_book,
            chapter_outline_commands::detect_chapter_outline,
            chapter_outline_commands::chapter_headers_for_pattern,
            candidate_finder_commands::find_candidates,
            candidate_finder_commands::cancel_candidate_run,
            candidate_finder_commands::candidate_context,
            candidate_finder_commands::index_open_book,
            candidate_finder_commands::prune_book_index,
            engine_index::rebuild_engine_index,
            engine_index::recount_words_at_launch,
            engine_index::translate_with_index,
        ]);

    // macOS only: Tauri reloads the page when WebKit kills its web-content process. Our handler
    // logs it first (webview_diagnostics.rs); it replaces the default, so it reloads too.
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(
        webview_diagnostics::on_web_content_terminated,
    );

    builder
        .run(tauri::generate_context!())
        .expect("Failed to start Chinese-Vietnamese Translator. Please check your system configuration and try again. If the problem persists, please report it at: https://github.com/lhak1341/chinese-translator-tauri/issues");
}
