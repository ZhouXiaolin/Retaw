// Retaw desktop shell. The full backend (axum HTTP/SSE server wrapping the
// flown agent) lives in the `flown-server` workspace; here we only create a
// dedicated tokio runtime, spawn `flown_server::start_backend` on it, and keep
// the runtime alive for the lifetime of the app.
use flown_server::BackendConfig;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // Resolve the data directory. Default is `~/.flown`; on the desktop
            // host we honour that convention (config already expands `~`).
            let config = BackendConfig::default();

            // Dedicated multi-threaded runtime so agent loops / SSE streams
            // never touch the Tauri main thread.
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .thread_name("bleep-backend")
                .enable_all()
                .build()
                .expect("failed to build backend runtime");

            runtime.spawn(async move {
                if let Err(e) = flown_server::start_backend(config).await {
                    eprintln!("[retaw] backend error: {e}");
                }
            });

            // Keep the runtime alive for the lifetime of the app (dropping it
            // would shut the backend down).
            app.manage(runtime);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
