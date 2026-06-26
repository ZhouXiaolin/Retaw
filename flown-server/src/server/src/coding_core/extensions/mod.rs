//! Extension layer (M2a).
//!
//! Composable capabilities plugged into the agent without modifying the core
//! event loop. An [`Extension`](types::Extension) publishes commands, tools,
//! and hooks via an [`ExtensionApi`](types::ExtensionApi) during a one-time
//! `register` pass; the runtime splits the result along the thread boundary
//! (see [`runner`] and the threading-model doc there).
//!
//! See `docs/adr/0001-async-extension-context-and-command-proxy.md` for the
//! architecture and `docs/superpowers/specs/2026-06-17-btw-extension-design.md`
//! for the per-extension writing convention.
//!
//! M2a originally shipped `/mcp`; the extension layer now also owns user-facing
//! commands that need host capabilities (`/btw`, `/model`, `/compact`).

pub mod btw;
pub mod compact;
pub mod mcp;
pub mod model;
pub mod runner;
pub mod types;

use std::sync::Arc;

use flown_agent::{AgentHarness, AgentTool};

use crate::config::Config;

pub use runner::{CommandSide, CommandTable, ToolSide, build};
pub use types::Extension;

/// Run every extension's `register` on the tokio side and split the result.
///
/// Returns the tokio-side [`ToolSide`] (owns the harness, reconciles tools)
/// and the iodilos-side [`CommandTable`] (pure metadata, to be `bind`-ed to
/// the `UiState` sink once iodilos has mounted).
///
/// `built_in_tools` are the non-extension tools (read/bash/edit/write) that
/// live outside this layer. They are held by [`ToolSide`] so every
/// `harness.set_tools` call carries the **full** set — `set_tools` is full-replace
/// (`harness.rs:528`), so omitting them would wipe the built-ins on reconcile.
pub fn build_runner(
    harness: Arc<AgentHarness>,
    config: Config,
    built_in_tools: Vec<AgentTool>,
) -> (ToolSide, CommandTable) {
    let extensions: Vec<Box<dyn Extension>> = vec![
        Box::new(mcp::McpExtension::new(config.clone())),
        Box::new(btw::BtwExtension::new()),
        Box::new(model::ModelExtension::new()),
        Box::new(compact::CompactExtension::new()),
    ];
    build(harness, built_in_tools, extensions)
}
