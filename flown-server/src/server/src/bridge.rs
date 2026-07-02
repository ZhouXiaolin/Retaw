//! Bridge: convert `HarnessEvent` callbacks into flat SSE event JSON that the
//! frontend consumes for streaming chat rendering.
//!
//! Event taxonomy (sent as `data: {json}\n\n`):
//!   { type: "message_start",  role, ... }
//!   { type: "text_delta",     delta, contentIndex }
//!   { type: "thinking_delta", delta, contentIndex }
//!   { type: "tool_call",      toolName, toolCallId, input? }
//!   { type: "tool_result",    toolName, toolCallId, isError, output, details? }
//!   { type: "message_end",    role }
//!   { type: "agent_end" }
//!   { type: "error",          message }
use flown_agent::{AgentHarnessEvent as HarnessEvent, AgentMessage};
use flown_ai::AssistantMessageEvent;
use serde::Serialize;
use ts_rs::TS;

/// A single SSE event payload.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SseEvent {
    /// Emitted once at the start of a subagent run, carrying the id of the
    /// conversation the run created. Lets the frontend open that conversation
    /// as a tab (live tail + history replay). Only produced by the
    /// `/api/agents/run` endpoint; the parent agent's curl ignores it.
    RunStart {
        #[serde(rename = "runId")]
        run_id: String,
        #[serde(rename = "convId")]
        conv_id: String,
        agent: String,
        prompt: String,
    },
    /// A message (user prompt echoed, or assistant turn starting).
    MessageStart {
        role: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        text: Option<String>,
    },
    TextStart {
        #[serde(rename = "contentIndex")]
        content_index: usize,
    },
    TextDelta {
        #[serde(rename = "contentIndex")]
        content_index: usize,
        delta: String,
    },
    TextEnd {
        #[serde(rename = "contentIndex")]
        content_index: usize,
        content: String,
    },
    ThinkingStart {
        #[serde(rename = "contentIndex")]
        content_index: usize,
    },
    ThinkingDelta {
        #[serde(rename = "contentIndex")]
        content_index: usize,
        delta: String,
    },
    ThinkingEnd {
        #[serde(rename = "contentIndex")]
        content_index: usize,
        content: String,
    },
    ToolCallStart {
        #[serde(rename = "contentIndex")]
        content_index: usize,
    },
    ToolCallDelta {
        #[serde(rename = "contentIndex")]
        content_index: usize,
        delta: String,
    },
    ToolCallEnd {
        #[serde(rename = "contentIndex")]
        content_index: usize,
        #[serde(rename = "toolCallId")]
        tool_call_id: String,
        #[serde(rename = "toolName")]
        tool_name: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional, type = "unknown")]
        input: Option<serde_json::Value>,
    },
    ToolCall {
        #[serde(rename = "toolCallId")]
        tool_call_id: String,
        #[serde(rename = "toolName")]
        tool_name: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional, type = "unknown")]
        input: Option<serde_json::Value>,
    },
    ToolResult {
        #[serde(rename = "toolCallId")]
        tool_call_id: String,
        #[serde(rename = "toolName")]
        tool_name: String,
        #[serde(rename = "isError")]
        is_error: bool,
        output: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional, type = "unknown")]
        details: Option<serde_json::Value>,
    },
    MessageEnd {
        role: String,
    },
    AgentEnd,
    /// A compaction run is starting (manual `/compact` or auto-compact). Lets
    /// the frontend show a "Compacting…" marker before the summary arrives.
    CompactionStart,
    /// A compaction run finished and a `Compaction` entry was persisted.
    CompactionDone {
        #[serde(rename = "tokensBefore")]
        tokens_before: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        summary: Option<String>,
        #[serde(rename = "keptEntryId")]
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        kept_entry_id: Option<String>,
    },
    /// Non-fatal harness/turn error surfaced as an error assistant message.
    Error {
        message: String,
    },
}

impl SseEvent {
    pub fn from_harness(event: &HarnessEvent) -> Vec<SseEvent> {
        match event {
            HarnessEvent::MessageStart { message } => {
                vec![SseEvent::MessageStart {
                    role: message_role(message),
                    text: message_text(message),
                }]
            }
            HarnessEvent::MessageUpdate {
                assistant_message_event,
                ..
            } => match assistant_message_event {
                AssistantMessageEvent::TextStart { content_index, .. } => {
                    vec![SseEvent::TextStart {
                        content_index: *content_index,
                    }]
                }
                AssistantMessageEvent::TextDelta {
                    content_index,
                    delta,
                    ..
                } => vec![SseEvent::TextDelta {
                    content_index: *content_index,
                    delta: delta.clone(),
                }],
                AssistantMessageEvent::TextEnd {
                    content_index,
                    content,
                    ..
                } => vec![SseEvent::TextEnd {
                    content_index: *content_index,
                    content: content.clone(),
                }],
                AssistantMessageEvent::ThinkingStart { content_index, .. } => {
                    vec![SseEvent::ThinkingStart {
                        content_index: *content_index,
                    }]
                }
                AssistantMessageEvent::ThinkingDelta {
                    content_index,
                    delta,
                    ..
                } => vec![SseEvent::ThinkingDelta {
                    content_index: *content_index,
                    delta: delta.clone(),
                }],
                AssistantMessageEvent::ThinkingEnd {
                    content_index,
                    content,
                    ..
                } => vec![SseEvent::ThinkingEnd {
                    content_index: *content_index,
                    content: content.clone(),
                }],
                AssistantMessageEvent::ToolCallStart { content_index, .. } => {
                    vec![SseEvent::ToolCallStart {
                        content_index: *content_index,
                    }]
                }
                AssistantMessageEvent::ToolCallDelta {
                    content_index,
                    delta,
                    ..
                } => vec![SseEvent::ToolCallDelta {
                    content_index: *content_index,
                    delta: delta.clone(),
                }],
                AssistantMessageEvent::ToolCallEnd {
                    content_index,
                    tool_call,
                    ..
                } => vec![SseEvent::ToolCallEnd {
                    content_index: *content_index,
                    tool_call_id: tool_call.id.clone(),
                    tool_name: tool_call.name.clone(),
                    input: Some(tool_call.arguments.clone()),
                }],
                _ => Vec::new(),
            },
            HarnessEvent::MessageEnd { message } => vec![SseEvent::MessageEnd {
                role: message_role(message),
            }],
            HarnessEvent::ToolExecutionStart {
                tool_call_id,
                tool_name,
                args,
            } => vec![SseEvent::ToolCall {
                tool_call_id: tool_call_id.clone(),
                tool_name: tool_name.clone(),
                input: Some(args.clone()),
            }],
            HarnessEvent::ToolExecutionEnd {
                tool_call_id,
                tool_name,
                result,
                is_error,
            } => vec![SseEvent::ToolResult {
                tool_call_id: tool_call_id.clone(),
                tool_name: tool_name.clone(),
                is_error: *is_error,
                output: tool_execution_result_text(result),
                details: tool_execution_result_details(result),
            }],
            HarnessEvent::ToolCall { .. } => Vec::new(),
            HarnessEvent::ToolResult { .. } => Vec::new(),
            HarnessEvent::SessionBeforeCompact { .. } => vec![SseEvent::CompactionStart],
            HarnessEvent::SessionCompact { compaction_entry, .. } => {
                if let Some(flown_agent::SessionTreeEntry::Compaction {
                    tokens_before,
                    summary,
                    first_kept_entry_id,
                    ..
                }) = compaction_entry
                {
                    vec![SseEvent::CompactionDone {
                        tokens_before: (*tokens_before).min(u32::MAX as u64) as u32,
                        summary: Some(summary.clone()),
                        kept_entry_id: Some(first_kept_entry_id.clone()),
                    }]
                } else {
                    // Compaction produced no entry (e.g. nothing to compact);
                    // surface a bare "done" so the UI marker resolves.
                    vec![SseEvent::CompactionDone {
                        tokens_before: 0,
                        summary: None,
                        kept_entry_id: None,
                    }]
                }
            }
            HarnessEvent::AgentEnd { .. } => vec![SseEvent::AgentEnd],
            _ => Vec::new(),
        }
    }

    /// Serialize for the SSE `data:` line.
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_else(|_| r#"{"type":"error"}"#.to_string())
    }
}

/// Extract a flat text view from a persisted tool result's `content` array.
/// Shared by the SSE bridge (live streaming) and the conversation history
/// endpoint so the two paths never diverge on how tool stdout is rendered.
pub(crate) fn tool_result_text_from_content(result: &serde_json::Value) -> String {
    tool_execution_result_text(result)
}

/// Extract non-null `details` from a persisted tool result.
pub(crate) fn tool_result_details_from_content(result: &serde_json::Value) -> Option<serde_json::Value> {
    tool_execution_result_details(result)
}

fn message_role(message: &AgentMessage) -> String {
    match message {
        AgentMessage::User(_) => "user".to_string(),
        AgentMessage::Assistant(_) => "assistant".to_string(),
        AgentMessage::ToolResult(_) => "tool".to_string(),
        AgentMessage::Custom(_) => "custom".to_string(),
    }
}

fn message_text(message: &AgentMessage) -> Option<String> {
    match message {
        AgentMessage::User(u) => match &u.content {
            flown_ai::MessageContent::Text(t) => Some(t.clone()),
            flown_ai::MessageContent::Blocks(blocks) => {
                let mut s = String::new();
                for b in blocks {
                    if let flown_ai::UserContentBlock::Text(t) = b {
                        s.push_str(&t.text);
                    }
                }
                if s.is_empty() { None } else { Some(s) }
            }
        },
        AgentMessage::Assistant(a) => {
            let mut s = String::new();
            for c in &a.content {
                if let flown_ai::AssistantContent::Text(t) = c {
                    s.push_str(&t.text);
                }
            }
            if s.is_empty() { None } else { Some(s) }
        }
        _ => None,
    }
}

fn non_null_details(details: &serde_json::Value) -> Option<serde_json::Value> {
    if details.is_null() {
        None
    } else {
        Some(details.clone())
    }
}

fn tool_execution_result_text(result: &serde_json::Value) -> String {
    let Some(content) = result.get("content").and_then(|v| v.as_array()) else {
        return String::new();
    };

    content
        .iter()
        .filter_map(tool_result_block_text)
        .collect::<Vec<_>>()
        .join("\n")
}

fn tool_result_block_text(block: &serde_json::Value) -> Option<String> {
    // `ToolResultContent` is internally tagged as `{ "type": "text", ... }`,
    // while older persisted/debug JSON may carry enum-style `{ "Text": ... }`
    // or `{ "text": ... }` wrappers. Accept all three so the SSE bridge never
    // drops successful Bash stdout and leaves the UI showing only "Done".
    if block.get("type").and_then(|v| v.as_str()) == Some("text") {
        return block
            .get("text")
            .and_then(|v| v.as_str())
            .map(str::to_string);
    }

    let text = block.get("Text").or_else(|| block.get("text"))?;
    if let Some(s) = text.as_str() {
        return Some(s.to_string());
    }
    text.get("text")
        .and_then(|v| v.as_str())
        .map(str::to_string)
}

fn tool_execution_result_details(result: &serde_json::Value) -> Option<serde_json::Value> {
    result.get("details").and_then(non_null_details)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn tool_execution_result_text_reads_internally_tagged_text_blocks() {
        let result = json!({
            "content": [
                {
                    "type": "text",
                    "content_type": "text",
                    "text": "/home/solaren/Projects/Retaw\n",
                    "text_signature": null
                }
            ],
            "details": null,
            "terminate": null
        });

        assert_eq!(
            tool_execution_result_text(&result),
            "/home/solaren/Projects/Retaw\n"
        );
    }

    #[test]
    fn tool_execution_result_text_keeps_legacy_wrapped_text_blocks() {
        let result = json!({
            "content": [
                { "Text": { "text": "stdout" } },
                { "text": { "text": "stderr" } }
            ]
        });

        assert_eq!(tool_execution_result_text(&result), "stdout\nstderr");
    }
}

/// Re-export so other modules can reference the SSE event type.
pub type SseEventStream =
    std::pin::Pin<Box<dyn futures::Stream<Item = Result<String, std::io::Error>> + Send>>;
