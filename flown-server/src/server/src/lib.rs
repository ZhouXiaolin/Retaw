//! flown-server: an axum HTTP/SSE server wrapping `flown-ai` + `flown-agent`
//! for the Retaw desktop client. Started on a dedicated tokio runtime from the
//! Tauri app's `lib.rs`; the frontend reaches it over HTTP + SSE on loopback.
//!
//! Public entry point: [`start_backend`].
pub mod api_key;
pub mod bridge;
pub mod builtins_extra;
pub mod coding_core;
pub mod config;
pub mod coreutils;
pub mod curl_builtin;
pub mod dto;
pub mod env;
pub mod fd;
pub mod project;
pub mod routes;
pub mod state;

pub use config::BackendConfig;
pub use state::AppState;

use anyhow::Result;
use axum::Router;
use axum::routing::{get, patch, post, put};
use tower_http::cors::{Any, CorsLayer};
/// Entry point spawned on the backend runtime. Builds app state and serves
/// the router on the configured loopback address.
pub async fn start_backend(config: BackendConfig) -> Result<()> {
    // Initialise tracing for the backend runtime.
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info,flown=debug")),
        )
        .try_init();

    // Ensure the data dir exists.
    if let Err(e) = std::fs::create_dir_all(&config.data_dir) {
        tracing::warn!("could not create data dir {:?}: {e}", config.data_dir);
    }

    let project_store = crate::project::ProjectStore::load(config.projects_index_path())?;
    let state = AppState::new(config.clone(), project_store)?;

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    let app = Router::new()
        .route("/api/health", get(routes::health))
        .route("/api/config", get(routes::runtime_config))
        .route("/api/providers", get(routes::providers))
        .route("/api/models", get(routes::models))
        .route("/api/skills", get(routes::list_skills))
        .route("/api/skills/{name}", patch(routes::set_skill_enabled))
        .route("/api/mcp", get(routes::list_mcp_servers))
        .route("/api/mcp/{server}/call", post(routes::mcp_call))
        .route("/api/mcp/{name}", patch(routes::set_mcp_server_disabled))
        .route("/api/agents", get(routes::list_agents))
        .route("/api/agents/run", post(routes::run_agent))
        .route("/api/projects", get(routes::list_projects))
        .route("/api/projects/ensure", post(routes::ensure_project))
        .route(
            "/api/projects/{id}",
            patch(routes::update_project).delete(routes::delete_project),
        )
        .route(
            "/api/projects/{project_id}/conversations",
            get(routes::list_conversations).post(routes::create_conversation),
        )
        .route(
            "/api/projects/{project_id}/conversations/{conv_id}",
            get(routes::get_conversation),
        )
        .route(
            "/api/projects/{project_id}/conversations/{conv_id}/prompt",
            post(routes::prompt),
        )
        .route(
            "/api/projects/{project_id}/conversations/{conv_id}/branches",
            get(routes::get_branch_tree),
        )
        .route(
            "/api/projects/{project_id}/conversations/{conv_id}/leaf",
            post(routes::set_leaf),
        )
        .route(
            "/api/projects/{project_id}/conversations/{conv_id}/abort",
            post(routes::abort),
        )
        // ── Brain routes ──
        .route("/api/brain", get(routes::brain_info))
        .route("/api/brain/ensure", post(routes::ensure_brain))
        .route(
            "/api/brain/pages",
            get(routes::brain_list_pages).post(routes::brain_create_page),
        )
        .route(
            "/api/brain/pages/{id}",
            get(routes::brain_read_page).delete(routes::brain_archive_page),
        )
        .route("/api/brain/pages/{id}/truth", put(routes::brain_update_truth))
        .route("/api/brain/pages/{id}/timeline", post(routes::brain_append_timeline))
        .route("/api/brain/pages/{id}/tags", patch(routes::brain_set_tags))
        .route(
            "/api/brain/root/{slug}",
            get(routes::brain_read_root).put(routes::brain_update_root),
        )
        .route("/api/brain/reindex", post(routes::brain_reindex))
        .route("/api/brain/links", get(routes::brain_lint_links))
        .layer(cors)
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(&config.bind_addr())
        .await
        .map_err(|e| anyhow::anyhow!("binding {}: {e}", config.bind_addr()))?;
    tracing::info!("flown-server listening on {}", config.base_url());
    println!("[flown-server] listening on {}", config.base_url());

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .map_err(|e| anyhow::anyhow!("server error: {e}"))?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        tokio::signal::ctrl_c()
            .await
            .expect("installed ctrl-c handler");
    };
    #[cfg(unix)]
    let terminate = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("installed SIGTERM handler")
            .recv()
            .await;
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}
