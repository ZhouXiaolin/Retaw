//! Subagent templates.
//!
//! A subagent is a *headless single-purpose agent invocation* driven by the
//! parent agent over the HTTP bridge (`POST /api/agents/run`). Each template is
//! a `~/.flown/agents/<name>.md` file: YAML frontmatter declaring the agent's
//! identity + constraints, and a markdown body that becomes its system prompt.
//!
//! This mirrors how `coding_core::skills` loads `~/.flown/skills` — the same
//! frontmatter parser, the same "list in the parent system prompt, body applied
//! on use" pattern — but an agent template also carries a *tool allowlist* and
//! optional model/thinking overrides, since unlike a skill it runs as an
//! independent harness rather than inline instructions.
//!
//! Two built-in templates are shipped by default (`general-purpose`,
//! `explore`); users can add their own `.md` files alongside them.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

const MAX_NAME_LENGTH: usize = 64;
const MAX_DESCRIPTION_LENGTH: usize = 1024;

/// A subagent template loaded from `~/.flown/agents/<name>.md`.
///
/// The `content` is the markdown body — it becomes the subagent's system
/// prompt. Frontmatter fields constrain the harness: which tools it can use,
/// which model / thinking level it runs with.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentTemplate {
    pub name: String,
    pub description: String,
    /// Markdown body → the subagent's system prompt.
    pub content: String,
    pub file_path: String,
    /// Tool allowlist (frontmatter `tools`, comma-separated). `None` ⇒ the full
    /// built-in coding tool set. Unknown names are dropped at build time.
    pub tools: Option<Vec<String>>,
    /// Optional model override as `provider/model_id`.
    pub model: Option<String>,
    /// Optional thinking-level override (off|minimal|low|medium|high|xhigh).
    pub thinking_level: Option<String>,
}

/// Load subagent templates from directories (e.g. `~/.flown/agents`). Errors
/// are non-fatal — a missing or unreadable dir just yields no agents. Each
/// directory is scanned one level deep for `*.md` files; later dirs override
/// earlier ones by name so a project-local `.claude/agents/foo.md` can shadow
/// `~/.flown/agents/foo.md`.
pub async fn load_agent_templates(dirs: &[&str]) -> Result<Vec<AgentTemplate>, String> {
    let mut by_name: HashMap<String, AgentTemplate> = HashMap::new();
    for dir in dirs {
        let path = std::path::Path::new(dir);
        if !path.exists() || !path.is_dir() {
            continue;
        }
        load_agents_from_dir(path, &mut by_name).await?;
    }
    // Stable order by name so the system-prompt listing is deterministic.
    let mut agents: Vec<AgentTemplate> = by_name.into_values().collect();
    agents.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(agents)
}

async fn load_agents_from_dir(
    dir: &std::path::Path,
    by_name: &mut HashMap<String, AgentTemplate>,
) -> Result<(), String> {
    let mut entries = tokio::fs::read_dir(dir)
        .await
        .map_err(|e| format!("Failed to read directory {}: {}", dir.display(), e))?;

    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|e| format!("Failed to read entry: {}", e))?
    {
        let path = entry.path();
        // Only top-level `.md` files; skip dotfiles and the frontmatter
        // template partials (`frontmatter.md`) oh-my-pi uses for rendering.
        if !path.is_file() {
            continue;
        }
        let file_name = entry.file_name().to_string_lossy().to_string();
        if !file_name.ends_with(".md") || file_name.starts_with('.') {
            continue;
        }
        if let Some(agent) = load_agent_from_file(&path).await? {
            by_name.insert(agent.name.clone(), agent);
        }
    }
    Ok(())
}

async fn load_agent_from_file(path: &std::path::Path) -> Result<Option<AgentTemplate>, String> {
    let content = tokio::fs::read_to_string(path)
        .await
        .map_err(|e| format!("Failed to read {}: {}", path.display(), e))?;

    let (frontmatter, body) = parse_frontmatter(&content)?;
    let fallback_name = path
        .file_stem()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();

    let name = frontmatter
        .get("name")
        .cloned()
        .unwrap_or_else(|| fallback_name.clone());
    let description = frontmatter.get("description").cloned().unwrap_or_default();

    for message in validate_name(&name, &fallback_name) {
        eprintln!("Warning: {} in {}", message, path.display());
    }
    for message in validate_description(&description) {
        eprintln!("Warning: {} in {}", message, path.display());
    }

    if description.trim().is_empty() {
        return Ok(None);
    }

    let tools = frontmatter.get("tools").map(|raw| {
        raw.split(',')
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .collect::<Vec<_>>()
    });
    let model = frontmatter
        .get("model")
        .filter(|s| !s.trim().is_empty())
        .cloned();
    let thinking_level = frontmatter
        .get("thinking-level")
        .or_else(|| frontmatter.get("thinkingLevel"))
        .filter(|s| !s.trim().is_empty())
        .cloned();

    Ok(Some(AgentTemplate {
        name,
        description,
        content: body,
        file_path: path.to_string_lossy().to_string(),
        tools,
        model,
        thinking_level,
    }))
}

/// Format the `<subagents>` block injected into the *parent* agent's system
/// prompt. Lists each available template and the curl invocation the parent
/// uses to spawn one. The parent picks a template, POSTs to the run endpoint,
/// and treats the streamed `agent_end` text as the result — exactly the same
/// HTTP-bridge pattern used for MCP skills.
pub fn format_agents_for_system_prompt(agents: &[AgentTemplate], base_url: &str) -> String {
    if agents.is_empty() {
        return String::new();
    }

    let mut output = Vec::new();
    output.push(
        "You can delegate work to a subagent: a headless single-purpose agent \
         that runs its own turn and returns a result. Use this for broad \
         codebase exploration, parallelizable research, or any subtask you \
         would otherwise hand off. The subagent cannot see your conversation — \
         pass it everything it needs in the prompt."
            .to_string(),
    );
    output.push(
        "Spawn a subagent with a single curl (it streams; the subagent's final \
         text answer comes back as SSE `agent_end` — read it from the stream). \
         Always pass the current working directory as `cwd`."
            .to_string(),
    );
    output.push(format!(
        "Example:\n\
         curl -N -sS -X POST {base_url}/api/agents/run \\\n  \
         -H 'Content-Type: application/json' \\\n  \
         -d '{{\"agent\":\"explore\",\"prompt\":\"<self-contained task>\",\"cwd\":\"<cwd>\"}}'\n\n\
         Use `-N` (no buffering) so output streams as it runs. Read the final \
         `{{\"type\":\"agent_end\",...}}` payload for the answer; intermediate \
         `text_delta`/`tool_*` events are the subagent working. Run ONE \
         subagent at a time (the bash tool is sequential) and wait for it to \
         finish before spawning the next."
    ));
    output.push(String::new());
    output.push("<available_subagents>".to_string());
    for agent in agents {
        output.push("  <subagent>".to_string());
        output.push(format!("    <name>{}</name>", escape_xml(&agent.name)));
        output.push(format!(
            "    <description>{}</description>",
            escape_xml(&agent.description)
        ));
        output.push("  </subagent>".to_string());
    }
    output.push("</available_subagents>".to_string());

    output.join("\n")
}

fn validate_name(name: &str, fallback: &str) -> Vec<String> {
    let mut errors = Vec::new();
    if name != fallback && !name.is_empty() {
        // name may legitimately differ from filename; only warn, don't reject.
    }
    if name.len() > MAX_NAME_LENGTH {
        errors.push(format!(
            "name exceeds {MAX_NAME_LENGTH} characters ({})",
            name.len()
        ));
    }
    if !name
        .chars()
        .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '-')
    {
        errors.push(
            "name contains invalid characters (must be lowercase a-z, 0-9, hyphens only)"
                .to_string(),
        );
    }
    errors
}

fn validate_description(description: &str) -> Vec<String> {
    if description.trim().is_empty() {
        vec!["description is required".to_string()]
    } else if description.len() > MAX_DESCRIPTION_LENGTH {
        vec![format!(
            "description exceeds {MAX_DESCRIPTION_LENGTH} characters ({})",
            description.len()
        )]
    } else {
        Vec::new()
    }
}

/// Parse YAML-like frontmatter from markdown content. Reuses the same trivial
/// `key: value` parser as skills so the two loaders stay consistent.
fn parse_frontmatter(content: &str) -> Result<(HashMap<String, String>, String), String> {
    let mut frontmatter = HashMap::new();
    let normalized = content.replace("\r\n", "\n").replace('\r', "\n");
    if !normalized.starts_with("---") {
        return Ok((frontmatter, normalized));
    }

    let rest = &normalized[3..];
    if let Some(end) = rest.find("\n---") {
        let yaml_str = &rest[..end];
        let body = rest[end + 4..].trim().to_string();

        for line in yaml_str.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if let Some((key, value)) = parse_yaml_line(line) {
                frontmatter.insert(key, value);
            }
        }
        Ok((frontmatter, body))
    } else {
        Ok((frontmatter, normalized))
    }
}

fn parse_yaml_line(line: &str) -> Option<(String, String)> {
    let colon_pos = line.find(':')?;
    let key = line[..colon_pos].trim().to_string();
    let value = line[colon_pos + 1..].trim();

    let value = if (value.starts_with('"') && value.ends_with('"'))
        || (value.starts_with('\'') && value.ends_with('\''))
    {
        value[1..value.len() - 1].to_string()
    } else {
        value.to_string()
    };

    Some((key, value))
}

fn escape_xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent_md(name: &str, description: &str, body: &str) -> String {
        format!("---\nname: {name}\ndescription: {description}\n---\n{body}")
    }

    #[tokio::test]
    async fn parses_frontmatter_tools_model_and_thinking() {
        let dir = std::env::temp_dir().join(format!("flown-agents-test-{}", uuid_like()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("explore.md"),
            "---\n\
             name: explore\n\
             description: Read-only scout\n\
             tools: read, bash\n\
             model: deepseek/deepseek-v4-flash\n\
             thinking-level: medium\n\
             ---\n\
             You are a scout.",
        )
        .unwrap();

        let dirs = vec![dir.to_string_lossy().to_string()];
        let refs: Vec<&str> = dirs.iter().map(String::as_str).collect();
        let agents = load_agent_templates(&refs).await.unwrap();
        assert_eq!(agents.len(), 1);
        let a = &agents[0];
        assert_eq!(a.name, "explore");
        assert_eq!(a.description, "Read-only scout");
        assert_eq!(a.tools.as_deref(), Some(&["read".to_string(), "bash".to_string()][..]));
        assert_eq!(a.model.as_deref(), Some("deepseek/deepseek-v4-flash"));
        assert_eq!(a.thinking_level.as_deref(), Some("medium"));
        assert!(a.content.contains("You are a scout."));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn skips_templates_without_description() {
        let dir = std::env::temp_dir().join(format!("flown-agents-test-{}", uuid_like()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("empty.md"), agent_md("empty", "", "body")).unwrap();
        std::fs::write(dir.join("good.md"), agent_md("good", "Has a description", "body")).unwrap();

        let dirs = vec![dir.to_string_lossy().to_string()];
        let refs: Vec<&str> = dirs.iter().map(String::as_str).collect();
        let agents = load_agent_templates(&refs).await.unwrap();
        assert_eq!(agents.len(), 1);
        assert_eq!(agents[0].name, "good");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn project_dir_overrides_home_by_name() {
        let home_dir = std::env::temp_dir().join(format!("flown-agents-test-{}", uuid_like()));
        let proj_dir = std::env::temp_dir().join(format!("flown-agents-test-{}", uuid_like()));
        std::fs::create_dir_all(&home_dir).unwrap();
        std::fs::create_dir_all(&proj_dir).unwrap();
        std::fs::write(
            home_dir.join("explore.md"),
            agent_md("explore", "home version", "home body"),
        )
        .unwrap();
        std::fs::write(
            proj_dir.join("explore.md"),
            agent_md("explore", "project version", "project body"),
        )
        .unwrap();

        let dirs = vec![
            home_dir.to_string_lossy().to_string(),
            proj_dir.to_string_lossy().to_string(),
        ];
        let refs: Vec<&str> = dirs.iter().map(String::as_str).collect();
        let agents = load_agent_templates(&refs).await.unwrap();
        assert_eq!(agents.len(), 1);
        assert_eq!(agents[0].description, "project version");

        let _ = std::fs::remove_dir_all(&home_dir);
        let _ = std::fs::remove_dir_all(&proj_dir);
    }

    #[test]
    fn system_prompt_block_lists_agents_and_endpoint() {
        let agents = vec![AgentTemplate {
            name: "explore".to_string(),
            description: "Read-only scout".to_string(),
            content: String::new(),
            file_path: String::new(),
            tools: None,
            model: None,
            thinking_level: None,
        }];
        let block = format_agents_for_system_prompt(&agents, "http://127.0.0.1:47821");
        assert!(block.contains("<available_subagents>"));
        assert!(block.contains("<name>explore</name>"));
        assert!(block.contains("Read-only scout"));
        assert!(block.contains("http://127.0.0.1:47821/api/agents/run"));
        assert!(block.contains("-N"));
    }

    #[test]
    fn empty_agent_list_produces_no_block() {
        assert!(format_agents_for_system_prompt(&[], "http://x").is_empty());
    }

    /// Cheap unique suffix for temp dirs so parallel tests don't collide.
    fn uuid_like() -> String {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
            .to_string()
    }
}
