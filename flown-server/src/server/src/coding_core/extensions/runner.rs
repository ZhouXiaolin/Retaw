//! Extension runtime, split along the thread boundary.
//!
//! [`Extension::register`](super::Extension::register) runs once on the
//! **tokio** side and produces pure `Send` data. That data is then split:
//!
//! - [`ToolSide`] stays on **tokio** — owns the harness and the live
//!   [`ToolStore`]s, reconciles dirty handles by calling
//!   `harness.set_tools().await`, and hosts extension background tasks.
//! - [`CommandSide`] moves to the **iodilos** side — owns the command table and
//!   a host runtime command proxy. It dispatches slash commands by constructing
//!   an [`ExtensionContext`] and awaiting the registered async handler.
//!
//! See `docs/adr/0001-async-extension-context-and-command-proxy.md` and the
//! threading-model note in [`super::types`].

use std::rc::Rc;
use std::sync::Arc;

use flown_agent::{AgentHarness, AgentTool};

use super::types::{CommandInvocation, Extension, ExtensionApi, RegisteredCommand, ToolHandle};

/// Run every extension's `register` on the tokio side, then split the result
/// into its tokio-side ([`ToolSide`]) and iodilos-side ([`CommandSide`]) halves.
///
/// `built_in_tools` are the non-extension tools (read/bash/edit/write); they
/// are prepended to every tool set the runner pushes to the harness, so the
/// full-replace `set_tools` call never drops them.
pub fn build(
    harness: Arc<AgentHarness>,
    built_in_tools: Vec<AgentTool>,
    extensions: Vec<Box<dyn Extension>>,
) -> (ToolSide, CommandTable) {
    let mut api = ExtensionApi::new();
    for ext in &extensions {
        ext.register(&mut api);
    }
    let (commands, one_shot_tools, _hooks, tool_stores, dirty_signal) = api.into_parts();

    let tool_side = ToolSide {
        harness,
        built_in_tools,
        one_shot_tools,
        tool_stores,
        dirty_signal,
    };
    let command_side = CommandTable { commands };
    (tool_side, command_side)
}

// ── tokio side ────────────────────────────────────────────────────────────

/// tokio-side runtime: owns the harness and reconciles tool edits.
///
/// The McpExtension's background task (cloned [`ToolHandle`] in hand) calls
/// `handle.add()`/`remove()` from tokio; the runtime's reconcile task
/// ([`Self::run_reconcile`]) wakes on the shared dirty signal and flushes those
/// edits into the harness.
///
/// Cheap to clone (every field is behind an `Arc` or a `Vec`). The runtime
/// keeps one clone for the reconcile loop and lets the iodilos side read the
/// initial tool set from another.
#[derive(Clone)]
pub struct ToolSide {
    harness: Arc<AgentHarness>,
    built_in_tools: Vec<AgentTool>,
    one_shot_tools: Vec<AgentTool>,
    tool_stores: Vec<Arc<super::types::ToolStore>>,
    /// Shared wakeup signal: every [`ToolStore`] fires it on edit, and
    /// [`Self::run_reconcile`] awaits it. One signal for all stores — the
    /// runner rebuilds the whole tool set on any edit.
    dirty_signal: Arc<tokio::sync::Notify>,
}

impl ToolSide {
    /// If any [`ToolHandle`] was dirtied since the last call, rebuild the full
    /// tool set and push it to the harness via `set_tools`. Async because
    /// `set_tools` is; poll this on the tokio side.
    pub async fn reconcile_tools(&self) {
        let any_dirty = self
            .tool_stores
            .iter()
            .any(|s| ToolHandle::from_store(s.clone()).take_dirty());
        if !any_dirty {
            return;
        }
        let all = self.all_tools();
        // Activate every currently-registered tool, while preserving any prior
        // active choice that still applies (e.g. a tool the user had not
        // deactivated). Passing `None` would have kept the pre-reconcile
        // active list, so an MCP server connecting at runtime — or a tool
        // added later via `ToolHandle::add` — would never reach the LLM.
        let previous_active = self.harness.active_tool_names();
        let mut next_active: Vec<String> = previous_active
            .into_iter()
            .filter(|name| all.iter().any(|t| t.name == *name))
            .collect();
        for tool in &all {
            if !next_active.contains(&tool.name) {
                next_active.push(tool.name.clone());
            }
        }
        let _ = self.harness.set_tools(all, Some(next_active)).await;
    }

    /// Drive reconcile in response to tool edits, instead of on a timer.
    ///
    /// Waits for the shared dirty signal, then reconciles. Repeats for the
    /// lifetime of the runtime. Because `Notify::notify_one` stores one permit
    /// when there is no waiter, an edit that lands between iterations is not
    /// lost: the next `notified().await` resolves immediately and
    /// `reconcile_tools` re-checks the dirty flag.
    ///
    /// One signal covers every store (each store fires the same `Notify`), so
    /// this is a single `notified().await` — no `select_all` or pinning needed.
    pub async fn run_reconcile(self) {
        loop {
            // Reconcile any edits already staged before we start waiting, so an
            // edit that happened during bootstrap is not deferred to the first
            // signal.
            self.reconcile_tools().await;
            self.dirty_signal.notified().await;
        }
    }

    /// The full current tool set: built-in + one-shot tools + every live store
    /// snapshot. Built-ins are prepended so they survive every full-replace
    /// `set_tools` (which would otherwise drop them when a reconcile fires).
    fn all_tools(&self) -> Vec<AgentTool> {
        let mut tools: Vec<AgentTool> = self.built_in_tools.clone();
        tools.extend(self.one_shot_tools.clone());
        for store in &self.tool_stores {
            tools.extend(ToolHandle::from_store(store.clone()).snapshot());
        }
        tools
    }

    /// The initial tool set, captured before any runtime edit. Used by agent
    /// bootstrap to seed `harness.set_tools` once.
    pub fn initial_tools(&self) -> Vec<AgentTool> {
        self.all_tools()
    }
}

// ── iodilos side ──────────────────────────────────────────────────────────

/// Pure, `Send` command metadata table. Built on tokio, then moved to iodilos
/// where it's wrapped into a [`CommandSide`].
pub struct CommandTable {
    pub commands: Vec<RegisteredCommand>,
}

impl CommandTable {
    /// Wrap this table into a dispatch-capable [`CommandSide`]. Called once
    /// from the iodilos mount closure. No runtime proxy is needed — the hosts
    /// are read from iodilos context at dispatch time.
    pub fn bind(self) -> CommandSide {
        CommandSide {
            commands: self.commands,
        }
    }
}

/// Iodilos-side command dispatcher. NOT `Send` — it is only ever used on the
/// iodilos thread, where it reads the capability hosts from context per
/// dispatch.
pub struct CommandSide {
    commands: Vec<RegisteredCommand>,
}

impl CommandSide {
    /// All registered commands, in registration order. The editor reads this
    /// to drive autocomplete and `/help`.
    pub fn commands(&self) -> &[RegisteredCommand] {
        &self.commands
    }

    /// Resolve `text` against registered commands. `text` is the full input
    /// (e.g. `/mcp list`). Returns the command + args if the name matches a
    /// registered command or one of its aliases.
    pub fn resolve(&self, text: &str) -> Option<(&RegisteredCommand, String)> {
        let mut parts = text.split_whitespace();
        let name = parts.next()?;
        let args = parts.collect::<Vec<_>>().join(" ");
        let cmd = self
            .commands
            .iter()
            .find(|c| c.name == name || c.meta.aliases.iter().any(|a| a == name))?;
        Some((cmd, args))
    }

    /// Dispatch a command by awaiting the registered async handler. Returns
    /// `true` if a registered command handled it.
    ///
    /// The [`CommandContext`] is built fresh here by reading the capability
    /// hosts (UI + session) and the main harness/config from iodilos context.
    /// It is handed to the handler and dropped when the handler's `use_future`
    /// completes — it never outlives this dispatch, which is the soundness
    /// invariant behind `CommandContext`'s `unsafe impl Send`.
    pub fn dispatch(&self, text: &str) -> bool {
        let Some((cmd, args)) = self.resolve(text) else {
            return false;
        };
        let invocation = CommandInvocation { args };
        let ui_host = iodilos::prelude::use_context::<Rc<crate::tui::hosts::UiHost>>();
        let session_host = iodilos::prelude::use_context::<Rc<crate::tui::hosts::SessionHost>>();
        let harness = iodilos::prelude::use_context::<Option<Arc<flown_agent::AgentHarness>>>();
        let config = iodilos::prelude::use_context::<crate::config::Config>();
        let ctx = crate::core::extensions::types::CommandContext::new(
            ui_host,
            session_host,
            harness,
            config,
        );
        let handler = cmd.handler.clone();
        iodilos::prelude::use_future(async move {
            if let Err(error) = handler(invocation, ctx.clone()).await {
                ctx.notify_error(format!("Extension command failed: {error}"));
            }
        });
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;
    use crate::core::extensions::types::CommandContext;
    use crate::tui::editor::EditorState;
    use crate::tui::hosts::{SessionHost, UiHost};
    use crate::tui::overlay_stack::OverlayStack;
    use crate::tui::state::{EntryKind, UiState};

    /// Build a CommandSide (mcp registered) plus the live hosts + main state it
    /// dispatches against, and the reactive owner that keeps the state's signals
    /// alive. The mcp handler writes notifications through the UI host directly
    /// into `state`, so tests assert on `state.entries`.
    ///
    /// The owner is returned (not disposed) because the handler is awaited
    /// after this returns, and its `notify` writes into the owner's signals.
    fn command_side_with_state() -> (
        CommandSide,
        Rc<UiState>,
        Rc<UiHost>,
        Rc<SessionHost>,
        iodilos::reactive::RootHandle,
    ) {
        let captured: Rc<
            std::cell::RefCell<Option<(CommandSide, Rc<UiState>, Rc<UiHost>, Rc<SessionHost>)>>,
        > = Rc::new(std::cell::RefCell::new(None));
        let captured_for_closure = Rc::clone(&captured);
        let owner = iodilos::create_root(move || {
            let mut api = ExtensionApi::new();
            super::super::mcp::McpExtension::new(Config::default()).register(&mut api);
            let (commands, _, _, _, _) = api.into_parts();
            let side = CommandTable { commands }.bind();

            let overlay_stack = OverlayStack::new();
            let state = Rc::new(UiState::new(EditorState::default()));
            let ui_host = UiHost::new(overlay_stack, Rc::clone(&state), Config::default());
            let session_host = SessionHost::new(None, Rc::clone(&state));
            *captured_for_closure.borrow_mut() = Some((side, state, ui_host, session_host));
        });
        let (side, state, ui_host, session_host) = captured
            .borrow_mut()
            .take()
            .expect("captured in create_root");
        (side, state, ui_host, session_host, owner)
    }

    /// `/mcp list` resolves and its handler notifies "No MCP servers configured."
    /// on the main state (via the UI host).
    #[tokio::test]
    async fn mcp_list_handler_notifies() {
        let (side, state, ui_host, session_host, _owner) = command_side_with_state();
        let (cmd, args) = side.resolve("/mcp list").expect("/mcp should resolve");
        let ctx = CommandContext::new(ui_host, session_host, None, Config::default());
        (cmd.handler)(
            CommandInvocation { args },
            ctx,
        )
        .await
        .expect("handler should succeed");

        state.entries.with(|e| {
            let notified = e
                .iter()
                .any(|en| matches!(&en.kind, EntryKind::System(t) if t.contains("No MCP servers configured.")));
            assert!(notified, "main state should carry the notify text: {e:?}");
        });
    }

    /// A line that doesn't match any registered command returns `false`.
    #[test]
    fn resolve_unknown_command_returns_none() {
        let (side, _state, _ui, _session, _owner) = command_side_with_state();
        assert!(side.resolve("/help").is_none());
    }

    /// `/mcp` with no args (or `help`) shows help text; an unknown subcommand
    /// lands in the error channel (a red Error entry on the main state).
    #[tokio::test]
    async fn mcp_unknown_subcommand_is_error() {
        let (side, state, ui_host, session_host, _owner) = command_side_with_state();
        let (cmd, args) = side
            .resolve("/mcp frobnicate")
            .expect("/mcp should resolve");
        let ctx = CommandContext::new(ui_host, session_host, None, Config::default());
        (cmd.handler)(
            CommandInvocation { args },
            ctx,
        )
        .await
        .expect("handler should succeed");

        state.entries.with(|e| {
            let errored = e
                .iter()
                .any(|en| matches!(&en.kind, EntryKind::Error(t) if t.contains("frobnicate")));
            assert!(errored, "main state should carry the error text: {e:?}");
        });
    }
}
