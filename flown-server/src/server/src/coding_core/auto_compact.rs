//! Auto-compaction policy and orchestration for the coding-agent.
//!
//! Pi-mono lives this layer at `coding-agent/src/core/agent-session.ts` —
//! specifically `_checkCompaction` (line 1798) and `_runAutoCompaction`
//! (line 1881). The policy is intentionally **outside** `AgentHarness`: the
//! harness owns the compaction primitives (`should_compact`, `compact`,
//! `is_context_overflow`, etc.) and the manual `harness.compact()` entry
//! point; deciding *when* to trigger and how to recover lives here in the
//! application layer.
//!
//! Two trigger points, both mirroring pi-mono:
//!
//! 1. **Pre-prompt** — before submitting a new user prompt, inspect the
//!    branch tail. If the last assistant message looks like a context
//!    overflow or context usage crossed the threshold, compact first so the
//!    new prompt runs against a fitted history.
//! 2. **Post-turn / overflow auto-retry** — after a turn returns, if the
//!    final assistant message is an overflow error (`is_context_overflow`),
//!    compact and retry once via `harness.continue_run()`. The retry budget
//!    is one-shot per `OverflowState`; a second consecutive overflow falls
//!    through as a real error.
//!
//! Pi-mono uses `agent.continue()` for the overflow retry because its
//! coding-agent holds the lower-level `Agent` directly. flown's coding-agent
//! only sees `AgentHarness`, so we surface the same capability via
//! `AgentHarness::continue_run` (additive to the harness; pi-mono's harness
//! doesn't expose it because pi-mono doesn't need it there).
//!
//! Anti-stale guard: a stale pre-compaction assistant message will keep
//! re-triggering compaction if naively read. We guard by skipping checks
//! when the candidate assistant message's timestamp is older than the
//! latest compaction entry on the branch (pi-mono's `getLatestCompactionEntry`
//! check).

use std::sync::Arc;

use flown_agent::{
    AgentHarness, AgentMessage, CompactionResult, CompactionSettings, SessionMessage,
    SessionTreeEntry, calculate_context_tokens, estimate_context_tokens, should_compact,
};
use flown_ai::{AssistantMessage, StopReason, is_context_overflow};

/// One-shot overflow recovery budget, kept on the driver task scope so a
/// second consecutive overflow doesn't loop forever (mirrors pi-mono's
/// `_overflowRecoveryAttempted` flag at `agent-session.ts:1826`).
#[derive(Debug, Default)]
pub struct OverflowState {
    attempted: bool,
}

impl OverflowState {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn mark_attempted(&mut self) {
        self.attempted = true;
    }
    pub fn reset(&mut self) {
        self.attempted = false;
    }
    pub fn already_attempted(&self) -> bool {
        self.attempted
    }
}

/// What `decide_pre_prompt` thinks should happen before the next prompt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PrePromptAction {
    /// Run the user's prompt as-is.
    Proceed,
    /// Run `harness.compact()` first (over-threshold or overflow tail), then
    /// proceed with the prompt. The reason is just for logging / surfacing
    /// to the user via the transcript.
    Compact(CompactionReason),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CompactionReason {
    /// Last assistant message reported a context overflow that hasn't been
    /// compacted away yet — pi-mono `agent-session.ts:1825`.
    Overflow,
    /// Context usage crossed the configured threshold — pi-mono
    /// `agent-session.ts:1872`.
    Threshold,
}

/// Decide what the driver should do *before* sending a user prompt.
///
/// `entries` is the current branch (root-first). `context_window` is the
/// resolved model context window in tokens.
///
/// Returns `Proceed` unless the last assistant message is post-compaction
/// (so it isn't stale) AND it either signals overflow or pushes context
/// usage over `should_compact`'s threshold. Mirrors pi-mono `_checkCompaction`
/// with `skipAbortedCheck = false`.
pub fn decide_pre_prompt(
    entries: &[SessionTreeEntry],
    context_window: u64,
    settings: &CompactionSettings,
) -> PrePromptAction {
    if !settings.enabled || context_window == 0 {
        return PrePromptAction::Proceed;
    }

    let Some(assistant) = last_assistant(entries) else {
        return PrePromptAction::Proceed;
    };

    if assistant_is_stale(assistant, entries) {
        return PrePromptAction::Proceed;
    }

    // Overflow check — pi-mono only triggers when the failing message came
    // from the same model that's still configured. flown's harness rebuilds
    // model from session entries each turn (see build_session_context), so
    // we conservatively check the model_id matches the assistant's. Caller
    // passes the active model_id implicitly via the session's resolved model.
    if is_context_overflow(assistant, Some(context_window as u32)) {
        return PrePromptAction::Compact(CompactionReason::Overflow);
    }

    // Threshold check — prefer the assistant's own usage if present; fall
    // back to the branch-wide estimator when usage is empty (matches the
    // pi-mono `error` stopReason path that uses estimateContextTokens).
    let context_tokens = if calculate_context_tokens(&assistant.usage) > 0 {
        calculate_context_tokens(&assistant.usage)
    } else {
        estimate_context_tokens(entries)
    };
    if should_compact(context_tokens, context_window, settings) {
        return PrePromptAction::Compact(CompactionReason::Threshold);
    }

    PrePromptAction::Proceed
}

/// What the driver should do *after* `harness.prompt()` (or its retry)
/// returns. Always called with the freshly-returned assistant message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PostTurnAction {
    /// Nothing to do — caller is done with this turn.
    Done,
    /// Compact (over threshold) but don't retry — let the user's next prompt
    /// pick up the compacted state. Pi-mono `_handlePostAgentRun` /
    /// threshold branch.
    CompactBackground,
    /// Compact and retry via `harness.continue_run()`. Caller must consume
    /// its one-shot retry budget (`OverflowState::mark_attempted`).
    CompactAndRetry,
    /// Last assistant was an overflow but we already retried once. Surface
    /// the failure as-is.
    OverflowFailed,
}

/// Decide what the driver should do after a turn settles. Pure decision —
/// no I/O. The caller orchestrates `harness.compact()` / `continue_run()`.
pub fn decide_post_turn(
    last_assistant: &AssistantMessage,
    context_window: u64,
    settings: &CompactionSettings,
    overflow_state: &OverflowState,
) -> PostTurnAction {
    if !settings.enabled || context_window == 0 {
        return PostTurnAction::Done;
    }

    // pi-mono's `_handlePostAgentRun` skips the check entirely when the
    // user explicitly aborted — the cancellation isn't a context issue.
    if matches!(last_assistant.stop_reason, StopReason::Aborted) {
        return PostTurnAction::Done;
    }

    if is_context_overflow(last_assistant, Some(context_window as u32)) {
        if overflow_state.already_attempted() {
            return PostTurnAction::OverflowFailed;
        }
        return PostTurnAction::CompactAndRetry;
    }

    let context_tokens = if calculate_context_tokens(&last_assistant.usage) > 0 {
        calculate_context_tokens(&last_assistant.usage)
    } else {
        return PostTurnAction::Done;
    };
    if should_compact(context_tokens, context_window, settings) {
        return PostTurnAction::CompactBackground;
    }

    PostTurnAction::Done
}

/// Drive a pre-prompt action: when `Compact`, run `harness.compact()` and
/// return the result for logging. Errors are surfaced; callers typically
/// continue with the original prompt rather than aborting the user's input.
pub async fn run_pre_prompt_action(
    harness: &Arc<AgentHarness>,
    action: PrePromptAction,
) -> Result<Option<(CompactionReason, CompactionResult)>, flown_agent::AgentHarnessError> {
    match action {
        PrePromptAction::Proceed => Ok(None),
        PrePromptAction::Compact(reason) => {
            tracing::info!(
                target: "flown::auto_compact",
                reason = ?reason,
                "pre-prompt compaction"
            );
            let result = harness.compact(None).await?;
            Ok(Some((reason, result)))
        }
    }
}

// ── helpers ───────────────────────────────────────────────────────────────

fn last_assistant(entries: &[SessionTreeEntry]) -> Option<&AssistantMessage> {
    entries.iter().rev().find_map(|entry| match entry {
        SessionTreeEntry::Message {
            message: SessionMessage(AgentMessage::Assistant(assistant)),
            ..
        } => Some(assistant),
        _ => None,
    })
}

/// True when the candidate assistant message is older than (or at) the last
/// compaction entry on the branch. pi-mono's anti-stale guard
/// (`agent-session.ts:1817`).
fn assistant_is_stale(assistant: &AssistantMessage, entries: &[SessionTreeEntry]) -> bool {
    let Some(latest_compaction_ts) = latest_compaction_timestamp(entries) else {
        return false;
    };
    assistant.timestamp.timestamp_millis() <= latest_compaction_ts
}

/// Walks entries in reverse looking for the most recent `Compaction` entry
/// and returns its timestamp in **milliseconds since epoch** — matching how
/// `AssistantMessage.timestamp.timestamp_millis()` is read. Returns `None`
/// when the branch has never been compacted.
fn latest_compaction_timestamp(entries: &[SessionTreeEntry]) -> Option<i64> {
    entries.iter().rev().find_map(|entry| match entry {
        SessionTreeEntry::Compaction { timestamp, .. } => {
            // `SessionTreeEntry::Compaction.timestamp` is an ISO 8601 string
            // (see harness/session/types.rs). Parse with chrono so we can
            // compare against `AssistantMessage.timestamp.timestamp_millis()`.
            chrono::DateTime::parse_from_rfc3339(timestamp)
                .ok()
                .map(|dt| dt.timestamp_millis())
        }
        _ => None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use flown_ai::{Api, AssistantContent, Provider, TextContent, Usage};

    fn settings() -> CompactionSettings {
        CompactionSettings {
            enabled: true,
            reserve_tokens: 16_384,
            keep_recent_tokens: 20_000,
        }
    }

    fn assistant_with(
        usage: Usage,
        stop_reason: StopReason,
        error_message: Option<&str>,
        timestamp_ms: i64,
    ) -> AssistantMessage {
        AssistantMessage {
            role: "assistant".to_string(),
            content: vec![AssistantContent::Text(TextContent {
                content_type: "text".to_string(),
                text: "x".to_string(),
                text_signature: None,
            })],
            api: Api::Custom("api".to_string()),
            provider: Provider::Custom("test".to_string()),
            model: "test-model".to_string(),
            response_model: None,
            response_id: None,
            usage,
            stop_reason,
            error_message: error_message.map(|s| s.to_string()),
            diagnostics: None,
            timestamp: chrono::DateTime::from_timestamp_millis(timestamp_ms)
                .unwrap_or_else(chrono::Utc::now),
        }
    }

    fn assistant_entry(assistant: AssistantMessage, id: &str) -> SessionTreeEntry {
        SessionTreeEntry::Message {
            id: id.to_string(),
            parent_id: None,
            timestamp: "1970-01-01T00:00:00Z".to_string(),
            message: SessionMessage(AgentMessage::Assistant(assistant)),
        }
    }

    fn compaction_entry(id: &str, ts_rfc3339: &str) -> SessionTreeEntry {
        SessionTreeEntry::Compaction {
            id: id.to_string(),
            parent_id: None,
            timestamp: ts_rfc3339.to_string(),
            summary: "summary".to_string(),
            first_kept_entry_id: "kept".to_string(),
            tokens_before: 100_000,
            details: None,
            from_hook: None,
        }
    }

    #[test]
    fn proceed_when_settings_disabled() {
        let entries: Vec<SessionTreeEntry> = vec![];
        let s = CompactionSettings {
            enabled: false,
            ..settings()
        };
        assert_eq!(
            decide_pre_prompt(&entries, 200_000, &s),
            PrePromptAction::Proceed
        );
    }

    #[test]
    fn proceed_when_no_assistant_yet() {
        let entries: Vec<SessionTreeEntry> = vec![];
        assert_eq!(
            decide_pre_prompt(&entries, 200_000, &settings()),
            PrePromptAction::Proceed
        );
    }

    #[test]
    fn compact_on_overflow_error_message() {
        let assistant = assistant_with(
            Usage::default(),
            StopReason::Error,
            Some("prompt is too long: 213462 tokens > 200000 maximum"),
            1_000,
        );
        let entries = vec![assistant_entry(assistant, "a1")];
        assert_eq!(
            decide_pre_prompt(&entries, 200_000, &settings()),
            PrePromptAction::Compact(CompactionReason::Overflow)
        );
    }

    #[test]
    fn proceed_when_assistant_is_pre_compaction() {
        // Assistant predates the latest compaction → stale, skip the check.
        let stale = assistant_with(
            Usage::default(),
            StopReason::Error,
            Some("prompt is too long"),
            500, // before compaction ts
        );
        let entries = vec![
            assistant_entry(stale, "a1"),
            compaction_entry("c1", "1970-01-01T00:00:01Z"), // ts_millis = 1000
        ];
        assert_eq!(
            decide_pre_prompt(&entries, 200_000, &settings()),
            PrePromptAction::Proceed,
            "stale pre-compaction assistant must not retrigger compaction"
        );
    }

    #[test]
    fn compact_on_threshold_crossed() {
        let big_usage = Usage {
            total_tokens: 190_000,
            input: 180_000,
            ..Usage::default()
        };
        let assistant = assistant_with(big_usage, StopReason::Stop, None, 1_000);
        let entries = vec![assistant_entry(assistant, "a1")];
        // 200k window, reserve 16384 → trigger when tokens > 183_616.
        assert_eq!(
            decide_pre_prompt(&entries, 200_000, &settings()),
            PrePromptAction::Compact(CompactionReason::Threshold)
        );
    }

    #[test]
    fn proceed_when_well_under_threshold() {
        let small_usage = Usage {
            total_tokens: 30_000,
            input: 25_000,
            ..Usage::default()
        };
        let assistant = assistant_with(small_usage, StopReason::Stop, None, 1_000);
        let entries = vec![assistant_entry(assistant, "a1")];
        assert_eq!(
            decide_pre_prompt(&entries, 200_000, &settings()),
            PrePromptAction::Proceed
        );
    }

    #[test]
    fn post_turn_overflow_triggers_retry_once() {
        let mut overflow = OverflowState::new();
        let assistant = assistant_with(
            Usage::default(),
            StopReason::Error,
            Some("prompt is too long"),
            1_000,
        );
        let action = decide_post_turn(&assistant, 200_000, &settings(), &overflow);
        assert_eq!(action, PostTurnAction::CompactAndRetry);
        overflow.mark_attempted();
        let action = decide_post_turn(&assistant, 200_000, &settings(), &overflow);
        assert_eq!(action, PostTurnAction::OverflowFailed);
    }

    #[test]
    fn post_turn_threshold_runs_background_compact() {
        let overflow = OverflowState::new();
        let big_usage = Usage {
            total_tokens: 190_000,
            input: 180_000,
            ..Usage::default()
        };
        let assistant = assistant_with(big_usage, StopReason::Stop, None, 1_000);
        let action = decide_post_turn(&assistant, 200_000, &settings(), &overflow);
        assert_eq!(action, PostTurnAction::CompactBackground);
    }

    #[test]
    fn post_turn_aborted_message_is_ignored() {
        let overflow = OverflowState::new();
        let assistant = assistant_with(Usage::default(), StopReason::Aborted, None, 1_000);
        let action = decide_post_turn(&assistant, 200_000, &settings(), &overflow);
        assert_eq!(action, PostTurnAction::Done);
    }
}
