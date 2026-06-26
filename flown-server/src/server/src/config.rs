//! Backend configuration: HTTP bind address + data directory (`~/.flown`).
//!
//! All user data lives under a single root resolved as `~/.flown`:
//!   ~/.flown/
//!     projects.json              project index
//!     projects/<id>/sessions/    one cwd-bucketed jsonl tree per project
//!     logs/                      (future) rotated logs
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Backend runtime configuration.
#[derive(Debug, Clone)]
pub struct BackendConfig {
    /// Host to bind the axum server to. Loopback only by default.
    pub host: String,
    /// Port to bind the axum server to.
    pub port: u16,
    /// Root data directory (`~/.flown`).
    pub data_dir: PathBuf,
}

impl BackendConfig {
    /// The base URL the frontend should use to reach the backend.
    pub fn base_url(&self) -> String {
        format!("http://{}:{}", self.host, self.port)
    }

    pub fn bind_addr(&self) -> String {
        format!("{}:{}", self.host, self.port)
    }

    /// Path to the project index file.
    pub fn projects_index_path(&self) -> PathBuf {
        self.data_dir.join("projects.json")
    }

    /// Sessions root for a given project id.
    pub fn project_sessions_root(&self, project_id: &str) -> PathBuf {
        self.data_dir
            .join("projects")
            .join(project_id)
            .join("sessions")
    }

    /// Default config: `127.0.0.1:47821`, data dir `~/.flown`.
    pub fn default_with_port(port: u16) -> Self {
        Self {
            host: "127.0.0.1".to_string(),
            port,
            data_dir: default_data_dir(),
        }
    }
}

impl Default for BackendConfig {
    fn default() -> Self {
        Self::default_with_port(47821)
    }
}

/// Resolve `~/.flown`, expanding a leading `~` to the home directory.
/// Falls back to `<cwd>/.flown` if the home directory cannot be determined.
pub fn default_data_dir() -> PathBuf {
    if let Some(home) = home_dir() {
        return home.join(".flown");
    }
    std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join(".flown")
}

/// Best-effort home directory resolution.
fn home_dir() -> Option<PathBuf> {
    if let Some(home) = std::env::var_os("HOME") {
        if !home.is_empty() {
            return Some(PathBuf::from(home));
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(userprofile) = std::env::var_os("USERPROFILE") {
            if !userprofile.is_empty() {
                return Some(PathBuf::from(userprofile));
            }
        }
        if let (Some(drive), Some(path)) =
            (std::env::var_os("HOMEDRIVE"), std::env::var_os("HOMEPATH"))
        {
            let mut combined = drive;
            combined.push(path);
            return Some(PathBuf::from(combined));
        }
    }
    None
}

/// Serializable shape persisted to `projects.json` — kept here so the config
/// module owns the on-disk data-dir layout contract.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ProjectsIndexFile {
    pub projects: Vec<ProjectRecord>,
}

/// A project entry inside the index file.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectRecord {
    pub id: String,
    pub name: String,
    pub cwd: String,
    pub created_at: String,
}

/// Ensure a directory exists, creating it (and parents) if necessary.
pub fn ensure_dir(path: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(path)
}

/// Stringify a path for `FileSystem`-style absolute-path semantics.
pub fn path_to_string(path: &Path) -> String {
    path.to_string_lossy().to_string()
}
