//! Smoke test: start the backend on a throwaway port + temp data dir, then
//! exercise health/providers/projects/conversations endpoints with curl-like
//! HTTP calls. Run with: `cargo run --example smoke --offline`.
//!
//! Verifies the HTTP surface is wired end-to-end (no LLM calls — those need
//! an API key and would hit the network).
use flown_server::{BackendConfig, start_backend};
use std::path::PathBuf;
use std::time::Duration;
use tokio::time::sleep;

fn tmp_data_dir() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("flown-smoke-{}", uuid::Uuid::now_v7().simple()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let port = pick_port();
    let mut config = BackendConfig::default_with_port(port);
    config.data_dir = tmp_data_dir();

    // Spawn the server.
    let cfg = config.clone();
    tokio::spawn(async move {
        if let Err(e) = start_backend(cfg).await {
            eprintln!("[smoke] server error: {e}");
        }
    });

    // Wait for it to come up.
    sleep(Duration::from_millis(500)).await;
    let base = config.base_url();
    println!("[smoke] base = {base}");

    let client = reqwest::Client::new();

    // health
    let r = client.get(format!("{base}/api/health")).send().await?;
    assert_eq!(r.status(), 200);
    let body: serde_json::Value = r.json().await?;
    println!("[smoke] /api/health -> {body}");
    assert_eq!(body["status"], "ok");

    // providers
    let r = client.get(format!("{base}/api/providers")).send().await?;
    assert_eq!(r.status(), 200);
    let body: serde_json::Value = r.json().await?;
    let n = body["providers"].as_array().unwrap().len();
    println!("[smoke] /api/providers -> {n} providers");
    assert!(n > 10);

    // models for deepseek
    let r = client
        .get(format!("{base}/api/models?provider=deepseek"))
        .send()
        .await?;
    assert_eq!(r.status(), 200);

    // create project
    let r = client
        .post(format!("{base}/api/projects"))
        .json(&serde_json::json!({ "name": "demo", "cwd": "/tmp" }))
        .send()
        .await?;
    assert_eq!(r.status(), 201);
    let proj: serde_json::Value = r.json().await?;
    let pid = proj["id"].as_str().unwrap().to_string();
    println!("[smoke] created project {pid}");

    // create conversation
    let r = client
        .post(format!("{base}/api/projects/{pid}/conversations"))
        .json(&serde_json::json!({}))
        .send()
        .await?;
    assert_eq!(r.status(), 201);
    let conv: serde_json::Value = r.json().await?;
    let cid = conv["id"].as_str().unwrap().to_string();
    println!("[smoke] created conversation {cid}");

    // list conversations
    let r = client
        .get(format!("{base}/api/projects/{pid}/conversations"))
        .send()
        .await?;
    assert_eq!(r.status(), 200);
    let body: serde_json::Value = r.json().await?;
    let n = body["conversations"].as_array().unwrap().len();
    println!("[smoke] conversations -> {n}");
    assert_eq!(n, 1);

    // get conversation (builds harness)
    let r = client
        .get(format!("{base}/api/projects/{pid}/conversations/{cid}"))
        .send()
        .await?;
    assert_eq!(r.status(), 200);

    // list projects
    let r = client.get(format!("{base}/api/projects")).send().await?;
    assert_eq!(r.status(), 200);
    let body: serde_json::Value = r.json().await?;
    assert_eq!(body["projects"].as_array().unwrap().len(), 1);

    // Verify persistence: data_dir/projects.json exists.
    assert!(
        config.projects_index_path().exists(),
        "projects.json should exist"
    );

    println!("[smoke] ALL CHECKS PASSED ✅");
    Ok(())
}

fn pick_port() -> u16 {
    // Bind an ephemeral socket to discover a free port, then release it.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.local_addr().unwrap().port()
}
