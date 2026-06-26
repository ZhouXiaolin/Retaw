//! Pin-down tests for pi-mono ↔ flown semantic alignment that don't need a
//! live AgentHarness. Constructor / set_tools validation tests live in
//! `harness_api.rs` so they can share the env scaffolding.

use flown_agent::{
    AgentMessage, BashExecutionMessage, HarnessMessage, SessionMessage, SessionTreeEntry,
    bash_execution_to_text, build_session_context, convert_to_llm, create_branch_summary_message,
    create_compaction_summary_message,
};
use flown_ai::{Api, AssistantContent, AssistantMessage, Provider, StopReason, TextContent, Usage};

// ── Fix 2: messages.rs alignment (bash text + timestamp + summary affixes) ──

#[test]
fn bash_execution_to_text_matches_pi_mono_format() {
    // pi-mono shape: ``Ran `cmd`\n```\n{out}\n```\nCommand exited with code N\n\n[Output truncated. Full output: /path]``
    let msg = BashExecutionMessage {
        role: "bashExecution".into(),
        command: "ls -la".into(),
        output: "file1\nfile2".into(),
        exit_code: Some(2),
        cancelled: false,
        truncated: true,
        full_output_path: Some("/tmp/full.log".into()),
        timestamp: 1_700_000_000_000,
        exclude_from_context: None,
    };
    let rendered = bash_execution_to_text(&msg);
    let expected = "Ran `ls -la`\n```\nfile1\nfile2\n```\n\nCommand exited with code 2\n\n[Output truncated. Full output: /tmp/full.log]";
    assert_eq!(rendered, expected);
}

#[test]
fn bash_execution_to_text_handles_no_output_and_cancelled() {
    let msg = BashExecutionMessage {
        role: "bashExecution".into(),
        command: "true".into(),
        output: String::new(),
        exit_code: Some(0),
        cancelled: true,
        truncated: false,
        full_output_path: None,
        timestamp: 0,
        exclude_from_context: None,
    };
    let rendered = bash_execution_to_text(&msg);
    assert_eq!(rendered, "Ran `true`\n(no output)\n\n(command cancelled)");
}

#[test]
fn bash_execution_to_text_omits_exit_code_zero() {
    let msg = BashExecutionMessage {
        role: "bashExecution".into(),
        command: "echo hi".into(),
        output: "hi".into(),
        exit_code: Some(0),
        cancelled: false,
        truncated: false,
        full_output_path: None,
        timestamp: 0,
        exclude_from_context: None,
    };
    // pi-mono only appends "Command exited with code N" when N != 0.
    assert_eq!(bash_execution_to_text(&msg), "Ran `echo hi`\n```\nhi\n```");
}

#[test]
fn convert_to_llm_preserves_summary_timestamps_and_uses_pi_mono_affixes() {
    let branch = create_branch_summary_message("branch text", "entry-id");
    let compaction = create_compaction_summary_message("compact text", 42);
    let HarnessMessage::BranchSummary(ref b) = branch else {
        panic!("branch summary")
    };
    let HarnessMessage::CompactionSummary(ref c) = compaction else {
        panic!("compaction summary")
    };
    let branch_ts_millis = b.timestamp;
    let compaction_ts_millis = c.timestamp;

    let messages = convert_to_llm(&[branch.clone(), compaction.clone()]);
    assert_eq!(messages.len(), 2);

    let flown_ai::Message::User(branch_user) = &messages[0] else {
        panic!("expected user message")
    };
    assert_eq!(branch_user.timestamp.timestamp_millis(), branch_ts_millis);
    let flown_ai::MessageContent::Text(text) = &branch_user.content else {
        panic!("text")
    };
    // pi-mono BRANCH_SUMMARY_SUFFIX has no leading newline.
    assert_eq!(
        text,
        "The following is a summary of a branch that this conversation came back from:\n\n<summary>\nbranch text</summary>"
    );

    let flown_ai::Message::User(comp_user) = &messages[1] else {
        panic!("expected user message")
    };
    assert_eq!(comp_user.timestamp.timestamp_millis(), compaction_ts_millis);
    let flown_ai::MessageContent::Text(text) = &comp_user.content else {
        panic!("text")
    };
    // pi-mono COMPACTION_SUMMARY_SUFFIX leads with a newline.
    assert_eq!(
        text,
        "The conversation history before this point was compacted into the following summary:\n\n<summary>\ncompact text\n</summary>"
    );
}

// ── Fix 4: session model resolution — assistant participates in last-write-wins ──

#[test]
fn build_session_context_assistant_after_model_change_wins() {
    // pi-mono buildSessionContext walks entries once and updates `model` on
    // both model_change and assistant entries — the later assistant message
    // should override the earlier explicit model_change.
    let entries = vec![
        SessionTreeEntry::ModelChange {
            id: "1".into(),
            parent_id: None,
            timestamp: "1970".into(),
            provider: "old-provider".into(),
            model_id: "old-model".into(),
        },
        SessionTreeEntry::Message {
            id: "2".into(),
            parent_id: Some("1".into()),
            timestamp: "1971".into(),
            message: SessionMessage(AgentMessage::Assistant(AssistantMessage {
                role: "assistant".into(),
                content: vec![AssistantContent::Text(TextContent {
                    content_type: "text".into(),
                    text: "hi".into(),
                    text_signature: None,
                })],
                api: Api::Custom("api".into()),
                provider: Provider::Custom("new-provider".into()),
                model: "new-model".into(),
                response_model: None,
                response_id: None,
                usage: Usage::default(),
                stop_reason: StopReason::Stop,
                error_message: None,
                diagnostics: None,
                timestamp: chrono::Utc::now(),
            })),
        },
    ];

    let ctx = build_session_context(&entries);
    let (provider, model_id) = ctx.model.expect("model resolved");
    assert_eq!(provider, "new-provider");
    assert_eq!(model_id, "new-model");
}
