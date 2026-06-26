//! Project store: a JSON index at `<data_dir>/projects.json` mapping project
//! ids to `{id, name, cwd, created_at}`. Each project gets its own
//! `sessions/` subtree (managed by `JsonlSessionRepo`).
//!
//! flown-server has no native "project" concept — `JsonlSessionRepo` only
//! buckets sessions by cwd. This module layers project grouping on top and
//! owns the index file's read/write contract.
use crate::config::{ProjectRecord, ProjectsIndexFile};
use anyhow::{Context, Result};
use parking_lot::RwLock;
use std::path::PathBuf;
use std::sync::Arc;

/// Thread-safe project index backed by a JSON file.
pub struct ProjectStore {
    index_path: PathBuf,
    records: RwLock<Vec<ProjectRecord>>,
}

impl ProjectStore {
    /// Load the index from disk (creating an empty one if absent).
    pub fn load(index_path: PathBuf) -> Result<Arc<Self>> {
        let records = if index_path.exists() {
            let raw = std::fs::read_to_string(&index_path)
                .with_context(|| format!("reading {}", index_path.display()))?;
            let parsed: ProjectsIndexFile = serde_json::from_str(&raw)
                .with_context(|| format!("parsing {}", index_path.display()))?;
            parsed.projects
        } else {
            Vec::new()
        };
        Ok(Arc::new(Self {
            index_path,
            records: RwLock::new(records),
        }))
    }

    pub fn list(&self) -> Vec<ProjectRecord> {
        self.records.read().clone()
    }

    pub fn get(&self, id: &str) -> Option<ProjectRecord> {
        self.records.read().iter().find(|p| p.id == id).cloned()
    }

    /// Return an existing project for `cwd`, or create one atomically enough for
    /// the single-process desktop backend.
    pub fn get_or_create_by_cwd(&self, cwd: &str) -> Result<ProjectRecord> {
        if let Some(existing) = self.records.read().iter().find(|p| p.cwd == cwd).cloned() {
            return Ok(existing);
        }
        let name = std::path::Path::new(cwd)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Project".to_string());
        let record = ProjectRecord {
            id: uuid::Uuid::now_v7().to_string(),
            name,
            cwd: cwd.to_string(),
            created_at: chrono::Utc::now().to_rfc3339(),
        };
        self.records.write().push(record.clone());
        self.persist()?;
        Ok(record)
    }

    pub fn update(
        &self,
        id: &str,
        name: Option<&str>,
        cwd: Option<&str>,
    ) -> Result<Option<ProjectRecord>> {
        let mut guard = self.records.write();
        let rec = guard.iter_mut().find(|p| p.id == id);
        if let Some(rec) = rec {
            if let Some(name) = name {
                rec.name = name.to_string();
            }
            if let Some(cwd) = cwd {
                rec.cwd = cwd.to_string();
            }
            let updated = rec.clone();
            drop(guard);
            self.persist()?;
            Ok(Some(updated))
        } else {
            drop(guard);
            Ok(None)
        }
    }

    /// Delete a project. Returns whether it existed. Does NOT delete the
    /// sessions subtree — callers may want to keep history; left explicit.
    pub fn delete(&self, id: &str) -> Result<bool> {
        let mut guard = self.records.write();
        let before = guard.len();
        guard.retain(|p| p.id != id);
        let removed = guard.len() != before;
        drop(guard);
        if removed {
            self.persist()?;
        }
        Ok(removed)
    }

    fn persist(&self) -> Result<()> {
        if let Some(parent) = self.index_path.parent() {
            std::fs::create_dir_all(parent).ok();
        }
        let file = ProjectsIndexFile {
            projects: self.records.read().clone(),
        };
        let json = serde_json::to_string_pretty(&file)?;
        // Write atomically-ish: write to a temp sibling then rename.
        let tmp = self.index_path.with_extension("json.tmp");
        std::fs::write(&tmp, json)?;
        std::fs::rename(&tmp, &self.index_path)?;
        Ok(())
    }
}
