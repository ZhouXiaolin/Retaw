//! [`CompactExtension`] — registers the `/compact` command.
//!
//! Manual compaction is a slash command, so it lives in the extension command
//! layer alongside `/btw`, `/mcp`, and `/model`. Auto-compaction remains in the
//! agent-layer driver (`core::auto_compact`): that policy decides *when* to
//! compact around normal turns, while this extension is only the user-triggered
//! entry point.

use std::sync::Arc;

use super::types::{CommandContext, CommandMeta, Extension, ExtensionApi};

/// The `/compact` extension. Stateless beyond registration.
pub struct CompactExtension;

impl CompactExtension {
    pub fn new() -> Self {
        Self
    }
}

impl Default for CompactExtension {
    fn default() -> Self {
        Self::new()
    }
}

impl Extension for CompactExtension {
    fn name(&self) -> &'static str {
        "compact"
    }

    fn register(&self, api: &mut ExtensionApi) {
        api.register_command(
            "/compact",
            CommandMeta::simple("Compact conversation"),
            Arc::new(|invocation, ctx| {
                Box::pin(async move { run_manual_compact(&invocation.args, ctx).await })
            }),
        );
    }
}

/// Parse `/compact [<instructions>]` arguments. Whitespace-only arguments are
/// treated as no custom instructions.
pub fn parse_compact_args(args: &str) -> Option<String> {
    let trimmed = args.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Runtime handler for `/compact [<instructions>]`.
///
/// Runs compaction on tokio (where the harness lives) and applies transcript /
/// busy-state updates on the iodilos command future when the result returns.
pub async fn run_manual_compact(args: &str, ctx: CommandContext) -> anyhow::Result<()> {
    let Some(harness) = ctx.harness.clone() else {
        ctx.notify_error("No LLM agent available. /compact is unavailable in session-only mode.");
        return Ok(());
    };

    if ctx.ui.is_busy() {
        ctx.notify_error("Agent is busy; wait for the current turn before running /compact.");
        return Ok(());
    }

    let instructions = parse_compact_args(args);
    let label = match instructions.as_deref() {
        Some(text) => format!("Compacting conversation… ({text})"),
        None => "Compacting conversation…".to_string(),
    };
    ctx.notify(label);
    ctx.ui.set_busy(true);

    let (tx, rx) = tokio::sync::oneshot::channel();
    let h = harness.clone();
    tokio::spawn(async move {
        let result = h.compact(instructions.as_deref()).await;
        let _ = tx.send(result);
    });

    match rx.await {
        Ok(Ok(result)) => {
            ctx.notify(format!(
                "Compacted: {} tokens summarised into a {}-char summary.",
                result.tokens_before,
                result.summary.len()
            ));
        }
        Ok(Err(error)) => {
            ctx.notify_error(format!("/compact failed: {error}"));
        }
        Err(_) => {
            ctx.notify_error("/compact background task was cancelled");
        }
    }
    ctx.ui.set_busy(false);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_compact_args_empty() {
        assert_eq!(parse_compact_args(""), None);
        assert_eq!(parse_compact_args("   "), None);
    }

    #[test]
    fn parse_compact_args_with_instructions() {
        assert_eq!(
            parse_compact_args("  focus on the bug fix  "),
            Some("focus on the bug fix".to_string())
        );
    }

    #[test]
    fn compact_extension_has_name() {
        assert_eq!(CompactExtension::new().name(), "compact");
    }
}
