//! [`McpExtension`] — the `/mcp` command plus MCP tools.
//!
//! Self-contained: the extension owns its `McpManager` lifecycle end-to-end —
//! spawning the connect-all on a background tokio task, publishing the live
//! tool snapshot through a [`ToolHandle`], and serving `/mcp <subcommand>`
//! readouts off the same handle. The TUI bootstrap does not need to know MCP
//! exists.
//!
//! Threading:
//! - `register` (tokio side) builds the empty manager, mints a `ToolHandle`,
//!   spawns the connect task. No `.await` blocks startup.
//! - The connect task calls `manager.connect_all().await`, then publishes the
//!   resulting `AgentTool`s through `handle.replace_all(...)` — the runner's
//!   reconcile loop picks it up via the shared dirty signal and pushes the
//!   new set into the harness.
//! - The `/mcp` command handler runs on iodilos. It needs the manager for
//!   `status` readouts; it uses `try_lock` so a still-connecting server can
//!   never block the UI thread.

use std::sync::Arc;

use flown_agent::{AgentTool, AgentToolError, AgentToolResult, ToolExecutionMode};
use serde_json::Value;
use tokio::sync::Mutex;

use crate::config::Config;
use crate::core::mcp::McpManager;

use super::types::{CommandMeta, Extension, ExtensionApi, SubcommandDef};

/// The MCP extension. Owns the `McpManager` lifecycle and a `ToolHandle` for
/// pushing tool snapshots into the runner.
pub struct McpExtension {
    config: Config,
}

impl McpExtension {
    pub fn new(config: Config) -> Self {
        Self { config }
    }
}

impl Extension for McpExtension {
    fn name(&self) -> &'static str {
        "mcp"
    }

    fn register(&self, api: &mut ExtensionApi) {
        // Nothing to wire if no servers are configured. Skip both the manager
        // and the tool handle — the runner's reconcile is a no-op without any
        // store, and `/mcp` still shows its config-only fallback.
        if self.config.mcp_servers.is_empty() {
            self.register_mcp_command(api, None);
            return;
        }

        // Build an empty manager up-front so the /mcp status handler always has
        // something to lock (no Option dance). The connect task fills it in.
        let manager = Arc::new(Mutex::new(McpManager::new(self.config.mcp_servers.clone())));
        let handle = api.tool_handle();

        // Hand the manager to the command handler (status readouts) before
        // spawning, so a fast `/mcp status` right after launch finds it.
        self.register_mcp_command(api, Some(Arc::clone(&manager)));

        // Background connect: connect_all + publish the resulting tool snapshot
        // through the handle. The reconcile loop in `ToolSide` (already
        // listening on the shared dirty signal) flushes it into the harness.
        let manager_for_connect = Arc::clone(&manager);
        tokio::spawn(async move {
            {
                let mut mgr = manager_for_connect.lock().await;
                mgr.connect_all().await;
            }
            // Build the agent tools with the manager Arc captured into each
            // tool's execute closure, then publish via the handle.
            let tools = build_agent_tools(Arc::clone(&manager_for_connect)).await;
            handle.replace_all(tools);
        });
    }
}

impl McpExtension {
    fn register_mcp_command(
        &self,
        api: &mut ExtensionApi,
        manager: Option<Arc<Mutex<McpManager>>>,
    ) {
        let config = self.config.clone();
        api.register_command(
            "/mcp",
            CommandMeta {
                description: "Manage MCP servers".into(),
                aliases: Vec::new(),
                subcommands: vec![
                    SubcommandDef {
                        name: "list".into(),
                        description: "List configured servers".into(),
                    },
                    SubcommandDef {
                        name: "status".into(),
                        description: "Show connection state".into(),
                    },
                    SubcommandDef {
                        name: "help".into(),
                        description: "Show MCP help".into(),
                    },
                ],
            },
            {
                let manager = manager.clone();
                Arc::new(move |invocation, ctx| {
                    let config = config.clone();
                    let manager = manager.clone();
                    Box::pin(async move {
                        match mcp_subcommand_text(&invocation.args, &config, manager.as_ref()) {
                            Ok(text) => ctx.ui.notify(text),
                            Err(text) => ctx.ui.notify_error(text),
                        }
                        Ok(())
                    })
                })
            },
        );
    }
}

/// Build the `AgentTool` set from the manager's currently-connected clients.
/// Called inside the connect task once `connect_all` returns; each tool's
/// `execute` closure captures a clone of the manager `Arc` so `call_tool`
/// dispatches through the same shared mutex.
async fn build_agent_tools(manager: Arc<Mutex<McpManager>>) -> Vec<AgentTool> {
    let tool_infos = {
        let mgr = manager.lock().await;
        mgr.tool_infos()
    };
    tool_infos
        .into_iter()
        .map(|info| {
            let manager = Arc::clone(&manager);
            let tool_name = info.name.clone();
            let description = info.description.clone();
            let parameters = info.input_schema.clone();
            AgentTool {
                name: info.name,
                label: info.label,
                description,
                parameters,
                execute: Arc::new(move |_id, args, _abort, _update| {
                    let manager = Arc::clone(&manager);
                    let tool_name = tool_name.clone();
                    Box::pin(async move {
                        let result = {
                            let mut mgr = manager.lock().await;
                            mgr.call_tool(&tool_name, args).await
                        };
                        match result {
                            Ok(output) => Ok(AgentToolResult {
                                content: vec![flown_ai::ToolResultContent::Text(
                                    flown_ai::TextContent {
                                        content_type: "text".to_string(),
                                        text: output,
                                        text_signature: None,
                                    },
                                )],
                                details: Value::Null,
                                terminate: None,
                            }),
                            Err(e) => Err(AgentToolError::new(format!("MCP error: {e}"))),
                        }
                    })
                }),
                prepare_arguments: None,
                execution_mode: Some(ToolExecutionMode::Sequential),
            }
        })
        .collect()
}

/// Build `/mcp <subcommand>` output. When a live `McpManager` is available,
/// `/mcp status` reports actual connection state (connected/error/disconnected
/// + tool count); without one it falls back to config-only (disabled/enabled).
fn mcp_subcommand_text(
    args: &str,
    config: &Config,
    manager: Option<&Arc<Mutex<McpManager>>>,
) -> Result<String, String> {
    match args.trim() {
        "" | "help" => Ok(mcp_help_text()),
        "list" => Ok(mcp_list_text(config)),
        "status" => Ok(mcp_status_text(config, manager)),
        other => Err(format!(
            "Unknown /mcp subcommand: {other}. Type /mcp help for usage."
        )),
    }
}

fn mcp_help_text() -> String {
    let mut lines = vec!["MCP server management:".to_string()];
    for (name, desc) in [
        ("list", "List configured servers"),
        ("status", "Show connection state"),
        ("help", "Show MCP help"),
    ] {
        lines.push(format!("  /mcp {name:<10} {desc}"));
    }
    lines.join("\n")
}

fn mcp_list_text(config: &Config) -> String {
    if config.mcp_servers.is_empty() {
        return "No MCP servers configured.".into();
    }
    let mut lines = vec!["MCP Servers:".to_string()];
    for (name, server) in &config.mcp_servers {
        let status = if server.disabled {
            "disabled"
        } else {
            "enabled"
        };
        let full_cmd = if server.args.is_empty() {
            server.command.clone()
        } else {
            format!("{} {}", server.command, server.args.join(" "))
        };
        lines.push(format!("  {name}  - {full_cmd} ({status})"));
    }
    lines.push(String::new());
    lines.push("Use /mcp status to check connection state.".into());
    lines.join("\n")
}

/// `/mcp status` text. When a live `McpManager` is present and its lock is
/// acquirable without blocking (try_lock), reports real connection state per
/// server: connected (with tool count), error (with message), or disconnected.
/// Otherwise falls back to a config-only view (enabled/disabled) so the command
/// is never empty — this is the path you hit while the background `connect_all`
/// task is still running and holds the lock.
fn mcp_status_text(config: &Config, manager: Option<&Arc<Mutex<McpManager>>>) -> String {
    if config.mcp_servers.is_empty() {
        return "No MCP servers configured.".into();
    }

    if let Some(mgr) = manager
        && let Ok(mgr) = mgr.try_lock()
    {
        let infos = mgr.server_info();
        let mut lines = vec!["MCP Servers (live):".to_string()];
        use crate::core::types::McpServerStatus;
        for info in &infos {
            let icon = match info.status {
                McpServerStatus::Connected => "✓",
                McpServerStatus::Error => "✗",
                McpServerStatus::Disconnected => "○",
            };
            let suffix = match (&info.status, info.tool_count, info.error.as_deref()) {
                (McpServerStatus::Connected, n, _) => format!("({n} tools)"),
                (McpServerStatus::Error, _, Some(e)) => format!("error: {e}"),
                (McpServerStatus::Error, _, None) => "error".to_string(),
                (McpServerStatus::Disconnected, _, _) => "disconnected".to_string(),
            };
            let full_cmd = if info.args.is_empty() {
                info.command.clone()
            } else {
                format!("{} {}", info.command, info.args.join(" "))
            };
            lines.push(format!("  {icon} {}  - {full_cmd} [{suffix}]", info.name));
        }
        return lines.join("\n");
    }

    let mut lines = vec!["MCP Servers (configured):".to_string()];
    for (name, server) in &config.mcp_servers {
        let icon = if server.disabled { "x" } else { "*" };
        let full_cmd = if server.args.is_empty() {
            server.command.clone()
        } else {
            format!("{} {}", server.command, server.args.join(" "))
        };
        lines.push(format!("  {icon} {name}  - {full_cmd}"));
    }
    lines.push(String::new());
    lines.push("Note: still connecting — re-run /mcp status in a moment for live state.".into());
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;

    fn empty_config() -> Config {
        Config::default()
    }

    #[test]
    fn mcp_help_subcommand() {
        let cfg = empty_config();
        let text = mcp_subcommand_text("help", &cfg, None).expect("expected text");
        assert!(text.contains("/mcp list"));
        assert!(text.contains("/mcp status"));
    }

    #[test]
    fn mcp_list_no_servers() {
        let cfg = empty_config();
        let text = mcp_subcommand_text("list", &cfg, None).expect("expected text");
        assert_eq!(text, "No MCP servers configured.");
    }

    #[test]
    fn mcp_unknown_subcommand_is_error() {
        let cfg = empty_config();
        assert!(mcp_subcommand_text("frobnicate", &cfg, None).is_err());
    }

    #[test]
    fn mcp_bare_invocation_shows_help() {
        let cfg = empty_config();
        assert!(mcp_subcommand_text("", &cfg, None).is_ok());
    }

    /// With no live manager, `/mcp status` falls back to the config view.
    #[test]
    fn mcp_status_no_live_manager_falls_back_to_config() {
        let cfg = empty_config();
        let text = mcp_subcommand_text("status", &cfg, None).expect("expected text");
        assert!(text.contains("configured"), "fallback text: {text}");
    }
}
