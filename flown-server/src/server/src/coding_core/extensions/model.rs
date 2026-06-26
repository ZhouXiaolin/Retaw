//! [`ModelExtension`] — registers the `/model` command.
//!
//! `/model` opens the model + thinking-intensity picker overlay. The extension
//! is stateless beyond registration; the picker is built from the main harness
//! + config and pushed as a pure-UI overlay via `ctx.ui.open_overlay` (no
//! session fork — proving the UI axis is usable without the session axis).

use std::rc::Rc;

use super::types::{CommandContext, CommandMeta, Extension, ExtensionApi};
use crate::tui::hosts::OverlayOpts;
use crate::tui::overlay_stack::OverlayGeometry;

/// The `/model` extension. Stateless beyond registration.
pub struct ModelExtension;

impl ModelExtension {
    pub fn new() -> Self {
        Self
    }
}

impl Default for ModelExtension {
    fn default() -> Self {
        Self::new()
    }
}

impl Extension for ModelExtension {
    fn name(&self) -> &'static str {
        "model"
    }

    fn register(&self, api: &mut ExtensionApi) {
        api.register_command(
            "/model",
            CommandMeta::simple("Select a model or thinking level (Esc to dismiss)"),
            std::sync::Arc::new(|_invocation, ctx| {
                Box::pin(async move { open_model_overlay(ctx).await })
            }),
        );
    }
}

/// Runtime handler for `/model` — pure UI axis (no session fork).
pub async fn open_model_overlay(ctx: CommandContext) -> anyhow::Result<()> {
    if ctx.ui.overlay_is_active() {
        ctx.notify("An overlay is already active. Close it before opening another.");
        return Ok(());
    }
    let Some(harness) = ctx.harness.clone() else {
        ctx.notify_error("No LLM agent available. Cannot open the model picker.");
        return Ok(());
    };
    let parts = crate::tui::components::model_overlay::model_overlay_parts(
        harness,
        Rc::clone(ctx.ui.overlay_stack()),
        ctx.config.clone(),
    );
    ctx.ui.open_overlay(
        parts.content,
        OverlayOpts {
            geometry: OverlayGeometry::Inset { ratio: 0.125 },
            on_key: Some(parts.on_key),
            ..Default::default()
        },
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_extension_has_name() {
        assert_eq!(ModelExtension::new().name(), "model");
    }
}
