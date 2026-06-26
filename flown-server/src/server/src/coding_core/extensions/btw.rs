//! [`BtwExtension`] — registers the `/btw` command.
//!
//! `/btw` drives the conversation stack through the async `ExtensionContext`.
//! The extension owns the `/btw` policy and calls only the generic overlap API.
//!
//! Argument parsing (`/btw` vs `/btw <message>`) is a pure, unit-tested
//! function so it stays testable without a TUI.

use std::rc::Rc;

use super::types::{CommandContext, CommandMeta, Extension, ExtensionApi};
use crate::tui::components::overlay_conversation::{
    OverlayConversationProps, handle_overlay_key, overlay_conversation,
};
use crate::tui::hosts::{ForkOpts, OverlayOpts};
use crate::tui::overlay_stack::OverlayGeometry;

/// The `/btw` extension. Stateless beyond registration; all btw policy is in
/// [`open_btw_overlay`].
pub struct BtwExtension;

impl BtwExtension {
    pub fn new() -> Self {
        Self
    }
}

impl Default for BtwExtension {
    fn default() -> Self {
        Self::new()
    }
}

impl Extension for BtwExtension {
    fn name(&self) -> &'static str {
        "btw"
    }

    fn register(&self, api: &mut ExtensionApi) {
        api.register_command(
            "/btw",
            CommandMeta::simple(
                "Open a temporary side conversation (forks current history; Ctrl+C to exit)",
            ),
            std::sync::Arc::new(|invocation, ctx| {
                Box::pin(async move { open_btw_overlap(&invocation.args, ctx).await })
            }),
        );
    }
}

/// Parse the text after `/btw`. Returns the prompt to submit, or `None` when
/// the user invoked a bare `/btw` (enter an empty btw transcript, wait for
/// input). Whitespace-only args are treated as empty.
///
/// Examples:
/// - `parse_btw_args("")` → `None`
/// - `parse_btw_args("   ")` → `None`
/// - `parse_btw_args("how do I print in rust")` → `Some("how do I print in rust")`
pub fn parse_btw_args(args: &str) -> Option<String> {
    let trimmed = args.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Runtime handler for `/btw`.
///
/// Demonstrates the orthogonal composition explicitly: the **session axis**
/// (`ctx.session.fork_layer`) and the **UI axis** (`ctx.ui.open_overlay`) are
/// two independent calls. The framework provides no type that couples them —
/// this handler wires the fork's state into the overlay's content factory and
/// the fork's teardown into the overlay's `on_close`.
///
/// Single-overlay (the UI host rejects a second overlay while one is active).
pub async fn open_btw_overlap(args: &str, ctx: CommandContext) -> anyhow::Result<()> {
    let prompt = parse_btw_args(args);

    // Already an overlay up — surface and bail.
    if ctx.ui.overlay_is_active() {
        ctx.notify("An overlay is already active. Close it before opening another.");
        return Ok(());
    }

    // ① Session axis: fork a concurrent agent layer from the main history.
    let layer = match ctx
        .session
        .fork_layer(ForkOpts {
            initial_prompt: prompt.clone(),
        })
        .await
    {
        Ok(layer) => layer,
        Err(error) => {
            ctx.notify_error(error.to_string());
            return Ok(());
        }
    };

    // ② UI axis: open a full-bleed overlay bound to the fork's state. The
    // content factory and key handler capture the layer's state + submit
    // closure; the overlay's teardown runs the fork's teardown (unsubscribe →
    // shutdown driver → drop). The layer's submit returns a SubmitOutcome; the
    // overlay's key handler only needs fire-and-forget, so we wrap it to push
    // the user row + reflect busy/error on the fork's state.
    let state = Rc::clone(&layer.state);
    let submit_outcome = Rc::clone(&layer.submit);
    let config = ctx.config.clone();

    // Fire-and-forget submit used by the overlay's key handler.
    let submit_state = Rc::clone(&state);
    let submit: Rc<dyn Fn(String)> = Rc::new(move |text| {
        let text = text.trim().to_string();
        if text.is_empty() || submit_state.busy.get() {
            return;
        }
        submit_state.push_user(&text);
        crate::tui::hosts::SessionHost::submit_prompt(&submit_state, &submit_outcome, text);
    });

    let state_for_key = Rc::clone(&state);
    let content: Rc<dyn Fn() -> iodilos::prelude::View> = Rc::new(move || {
        overlay_conversation(OverlayConversationProps {
            state: Rc::clone(&state),
            tail_label: Some("btw".to_string()),
        })
    });

    // The overlay's close path: pop the overlay; OverlayStack::pop runs the
    // overlay's on_close (which carries the layer's teardown), so the load-
    // bearing order — unsubscribe → shutdown driver → drop — runs exactly
    // once regardless of whether the user hit Ctrl+C or the overlay was
    // dismissed some other way.
    let overlay_stack = Rc::clone(ctx.ui.overlay_stack());
    let close_for_key: Rc<dyn Fn()> = {
        let stack = Rc::clone(&overlay_stack);
        Rc::new(move || stack.pop())
    };
    let teardown_for_close = Rc::clone(&layer.teardown);
    let submit_for_key = Rc::clone(&submit);
    let config_for_key = config.clone();
    let on_key: Rc<dyn Fn(crossterm::event::KeyEvent) -> bool> = Rc::new(move |key| {
        handle_overlay_key(
            key,
            &state_for_key,
            &config_for_key,
            Rc::clone(&submit_for_key),
            Rc::clone(&close_for_key),
        )
    });

    ctx.ui.open_overlay(
        content,
        OverlayOpts {
            geometry: OverlayGeometry::FullBleed,
            dismissible: true,
            route_app_keys: false,
            on_key: Some(on_key),
            on_close: Some(teardown_for_close),
        },
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bare_btw_is_none() {
        assert_eq!(parse_btw_args(""), None);
    }

    #[test]
    fn whitespace_only_btw_is_none() {
        assert_eq!(parse_btw_args("   "), None);
        assert_eq!(parse_btw_args("\t\n"), None);
    }

    #[test]
    fn btw_with_message_is_some() {
        assert_eq!(
            parse_btw_args("how do I print in rust"),
            Some("how do I print in rust".to_string())
        );
    }

    #[test]
    fn btw_trims_surrounding_whitespace() {
        assert_eq!(
            parse_btw_args("  hello world  "),
            Some("hello world".to_string())
        );
    }
}
