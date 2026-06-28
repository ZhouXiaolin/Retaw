//! Shared application state: project index + per-project session repos + a
//! cache of live `AgentHarness` instances keyed by `(project_id, conv_id)`,
//! plus the brain (flown-brain) for persistent project memory.
use crate::api_key::get_api_key_and_headers;
use crate::coding_core::{self, mcp::McpServerConfig};
use crate::config::BackendConfig;
use crate::env::RealEnv;
use crate::project::ProjectStore;
use anyhow::{Context, Result};
use flown_agent::{
    AgentHarness, AgentHarnessOptions, AgentHarnessResources, AgentTool, AgentToolError,
    AgentToolResult, JsonlSessionListOptions, JsonlSessionMetadata, JsonlSessionRepo, Session,
    SessionRepo, SystemPromptConfig, ToolExecutionMode,
};
use flown_ai::{
    Model, ThinkingLevel, ToolResultContent, get_model, register_built_in_api_providers,
};
use flown_brain::BrainStore;
use parking_lot::RwLock;
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

/// Live harness cache key.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ConvKey {
    pub project_id: String,
    pub conv_id: String,
}

pub struct AppState {
    pub config: BackendConfig,
    pub project_store: Arc<ProjectStore>,
    pub base_env: Arc<RealEnv>,
    pub brain: Arc<BrainStore>,
    /// Live harnesses.
    harnesses: RwLock<HashMap<ConvKey, Arc<AgentHarness>>>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default)]
struct FlownConfig {
    #[serde(rename = "mcpServers")]
    mcp_servers: BTreeMap<String, McpServerConfig>,
    system_prompt_extra: String,
}

impl AppState {
    pub fn new(config: BackendConfig, project_store: Arc<ProjectStore>) -> Result<Arc<Self>> {
        // Register providers once at startup.
        register_built_in_api_providers();
        let base_env = Arc::new(RealEnv::new(
            std::env::current_dir()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|_| ".".to_string()),
        ));
        let brain = Arc::new(BrainStore::new(config.data_dir.join("brain")));
        Ok(Arc::new(Self {
            config,
            project_store,
            base_env,
            brain,
            harnesses: RwLock::new(HashMap::new()),
        }))
    }

    /// Resolve the default model. Falls back to deepseek-v4-flash (the agent's
    /// own default) if the registry lookup fails.
    pub fn default_model() -> Model {
        get_model("deepseek", "deepseek-v4-flash")
            .or_else(|| {
                flown_ai::get_providers()
                    .into_iter()
                    .next()
                    .and_then(|p| flown_ai::get_models(&p).into_iter().next())
            })
            .expect("at least one model must be registered")
    }

    /// Build a per-project session repo rooted at
    /// `<data_dir>/projects/<id>/sessions`.
    pub fn session_repo(&self, project_id: &str) -> Result<JsonlSessionRepo> {
        let project = self
            .project_store
            .get(project_id)
            .ok_or_else(|| anyhow::anyhow!("project not found: {project_id}"))?;
        // Ensure the project's sessions root exists.
        let root = self.config.project_sessions_root(project_id);
        std::fs::create_dir_all(&root).ok();
        // The repo uses the env's FileSystem trait. We hand it an env scoped to
        // the project cwd so cwd-bucketing is stable.
        let env = self.base_env.with_cwd(&project.cwd);
        let root_str = root.to_string_lossy().to_string();
        Ok(JsonlSessionRepo::new(Arc::new(env), root_str))
    }

    /// List conversations for a project.
    pub async fn list_conversations(&self, project_id: &str) -> Result<Vec<JsonlSessionMetadata>> {
        let repo = self.session_repo(project_id)?;
        repo.list(JsonlSessionListOptions { cwd: None })
            .await
            .context("listing sessions")
    }

    /// Create a new conversation in a project.
    pub async fn create_conversation(
        &self,
        project_id: &str,
        id: Option<String>,
    ) -> Result<JsonlSessionMetadata> {
        let project = self
            .project_store
            .get(project_id)
            .ok_or_else(|| anyhow::anyhow!("project not found: {project_id}"))?;
        let repo = self.session_repo(project_id)?;
        let options = flown_agent::JsonlSessionCreateOptions {
            id,
            cwd: project.cwd.clone(),
            parent_session_path: None,
        };
        let session = repo.create(options).await.context("creating session")?;
        // Echo back metadata: re-list and find by id (cheap header reads).
        let created_id = session_session_id(&session);
        drop(session);
        let all = repo.list(JsonlSessionListOptions { cwd: None }).await?;
        all.into_iter()
            .find(|m| m.base.id == created_id)
            .ok_or_else(|| anyhow::anyhow!("created session not found after create"))
    }

    /// Open a conversation as a live harness, building it from the persisted
    /// session (restoring model/thinking/tools via build_context).
    pub async fn get_or_build_harness(
        &self,
        project_id: &str,
        conv_id: &str,
    ) -> Result<Arc<AgentHarness>> {
        let key = ConvKey {
            project_id: project_id.to_string(),
            conv_id: conv_id.to_string(),
        };
        if let Some(h) = self.harnesses.read().get(&key) {
            return Ok(h.clone());
        }
        let harness = self.build_harness(project_id, conv_id).await?;
        self.harnesses.write().insert(key, harness.clone());
        Ok(harness)
    }

    async fn build_harness(&self, project_id: &str, conv_id: &str) -> Result<Arc<AgentHarness>> {
        let project = self
            .project_store
            .get(project_id)
            .ok_or_else(|| anyhow::anyhow!("project not found: {project_id}"))?;
        let repo = self.session_repo(project_id)?;
        // Find the session metadata, then open it.
        let metas = repo.list(JsonlSessionListOptions { cwd: None }).await?;
        let meta = metas
            .into_iter()
            .find(|m| m.base.id == conv_id)
            .ok_or_else(|| anyhow::anyhow!("conversation not found: {conv_id}"))?;
        let session = repo.open(meta.clone()).await.context("opening session")?;
        let ctx = session.build_context().await;

        // Resolve model: prefer the one recovered from history, else default.
        let model = ctx
            .model
            .and_then(|(p, id)| get_model(&p, &id))
            .unwrap_or_else(Self::default_model);

        let thinking = parse_thinking_level(&ctx.thinking_level);

        // Real env scoped to the project cwd.
        let env: Arc<RealEnv> = Arc::new(self.base_env.with_cwd(&project.cwd));
        let tool_env: Arc<dyn flown_agent::ExecutionEnv> = env.clone();
        let built_in_tools = coding_core::tools::built_in_coding_tools(tool_env.clone());
        let system_prompt = self.build_coding_system_prompt(&project.cwd).await;

        let options = AgentHarnessOptions {
            env: tool_env,
            session,
            tools: built_in_tools.clone(),
            resources: Some(AgentHarnessResources::default()),
            system_prompt: SystemPromptConfig::Static(system_prompt),
            get_api_key_and_headers: Some(std::sync::Arc::new(|m: &Model| {
                get_api_key_and_headers(m)
            })),
            stream_options: None,
            model,
            thinking_level: Some(thinking),
            active_tool_names: None,
            steering_mode: None,
            follow_up_mode: None,
        };
        let harness = Arc::new(AgentHarness::new(options));
        self.prepare_mcp_tools(harness.clone(), built_in_tools)
            .await;
        Ok(harness)
    }

    async fn build_coding_system_prompt(&self, cwd: &str) -> String {
        let config = self.load_flown_config();
        let context_files = coding_core::system_prompt::load_project_context_files(cwd);
        let skills = self.load_skills_raw(Some(cwd)).await;
        let base_url = format!("http://{}:{}", self.config.host, self.config.port);

        // Resolve project id from cwd — project store loads all records,
        // and project id is stable across conversations.
        let project_id = self
            .project_store
            .list()
            .iter()
            .find(|p| p.cwd == cwd)
            .map(|p| p.id.clone())
            .unwrap_or_else(|| cwd.rsplit('/').next().unwrap_or("default").to_string());

        let brain_section = brain_protocol_section(&base_url, &project_id);

        coding_core::system_prompt::build_system_prompt(
            coding_core::system_prompt::BuildSystemPromptOptions {
                cwd: cwd.to_string(),
                context_files,
                skills,
                append_system_prompt: if config.system_prompt_extra.trim().is_empty() {
                    None
                } else {
                    Some(config.system_prompt_extra)
                },
                brain_section: Some(brain_section),
                ..Default::default()
            },
        )
        .await
    }

    /// Resolve the skill scan roots: always `~/.flown/skills`, plus a
    /// project-local `.claude/skills` when a `cwd` is given. Mirrors the layout
    /// the coding system prompt depends on.
    fn skills_dirs(&self, cwd: Option<&str>) -> Vec<String> {
        let mut dirs = Vec::with_capacity(2);
        let home_skills_dir = home_dir()
            .map(|h| h.join(".flown").join("skills"))
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| ".flown/skills".to_string());
        dirs.push(home_skills_dir);
        if let Some(cwd) = cwd {
            dirs.push(
                std::path::Path::new(cwd)
                    .join(".claude")
                    .join("skills")
                    .to_string_lossy()
                    .to_string(),
            );
        }
        dirs
    }

    /// Load the raw skills from disk (same source as the system prompt). Errors
    /// are non-fatal — a missing/unreadable dir just yields no skills.
    async fn load_skills_raw(&self, cwd: Option<&str>) -> Vec<coding_core::skills::Skill> {
        let dirs = self.skills_dirs(cwd);
        let refs: Vec<&str> = dirs.iter().map(String::as_str).collect();
        coding_core::skills::load_skills(&refs).await.unwrap_or_default()
    }

    /// Public read-only view of available skills for the slash-command menu.
    /// Unlike the system-prompt injection, this does **not** filter out skills
    /// flagged `disable-model-invocation`: the user can still pick them
    /// explicitly from the menu even if the model wouldn't auto-invoke them.
    pub async fn list_skills(&self, cwd: Option<&str>) -> Vec<crate::dto::SkillDto> {
        self.load_skills_raw(cwd)
            .await
            .into_iter()
            .map(|s| crate::dto::SkillDto {
                name: s.name,
                description: s.description,
            })
            .collect()
    }

    async fn prepare_mcp_tools(&self, harness: Arc<AgentHarness>, built_in_tools: Vec<AgentTool>) {
        let config = self.load_flown_config();
        if config.mcp_servers.is_empty() {
            return;
        }

        let mut manager = coding_core::mcp::McpManager::new(config.mcp_servers);
        manager.connect_all().await;
        let manager = Arc::new(tokio::sync::Mutex::new(manager));
        let tool_infos = {
            let mgr = manager.lock().await;
            mgr.tool_infos()
        };
        if tool_infos.is_empty() {
            return;
        }

        let mut tools = built_in_tools;
        tools.extend(
            tool_infos
                .into_iter()
                .map(|info| mcp_agent_tool(info, manager.clone())),
        );
        let active_names = tools.iter().map(|t| t.name.clone()).collect();
        if let Err(e) = harness.set_tools(tools, Some(active_names)).await {
            tracing::warn!("failed to install MCP tools: {e}");
        }
    }

    fn load_flown_config(&self) -> FlownConfig {
        let path = self.config.data_dir.join("config.json");
        std::fs::read_to_string(path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default()
    }

    /// Drop a cached harness (e.g. after delete).
    pub fn evict(&self, project_id: &str, conv_id: &str) {
        let key = ConvKey {
            project_id: project_id.to_string(),
            conv_id: conv_id.to_string(),
        };
        self.harnesses.write().remove(&key);
    }
}

fn mcp_agent_tool(
    info: coding_core::types::ToolInfo,
    manager: Arc<tokio::sync::Mutex<coding_core::mcp::McpManager>>,
) -> AgentTool {
    let tool_name = info.name.clone();
    AgentTool {
        name: info.name,
        label: info.label,
        description: info.description,
        parameters: info.input_schema,
        execute: Arc::new(move |_id, args, _abort, _update| {
            let manager = manager.clone();
            let tool_name = tool_name.clone();
            Box::pin(async move {
                let result = {
                    let mut mgr = manager.lock().await;
                    mgr.call_tool(&tool_name, args).await
                };
                match result {
                    Ok(output) => Ok(AgentToolResult {
                        content: vec![ToolResultContent::Text(flown_ai::TextContent {
                            content_type: "text".to_string(),
                            text: output,
                            text_signature: None,
                        })],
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
}

fn home_dir() -> Option<std::path::PathBuf> {
    std::env::var_os("HOME")
        .filter(|home| !home.is_empty())
        .map(std::path::PathBuf::from)
}

/// Render the **Project Brain protocol** section spliced into the system prompt.
///
/// flown-server is a memory-native runtime: it has no per-project `BRAIN.md` /
/// `CLAUDE.md` / `AGENTS.md` file layer the way the file-based brain.md standard
/// does. So this string *is* the read/write contract — it carries the protocol
/// semantics (what belongs in the brain, the working rhythm, the data model), the
/// "use it actively" directive (the analogue of the `brain wire` agent-config
/// block), and the REST API reference. `base_url` is the loopback server address;
/// `project_id` is this project's brain namespace.
fn brain_protocol_section(base_url: &str, project_id: &str) -> String {
    format!(
        "## Project Brain — persistent memory\n\n\
This project has a **brain**: a persistent memory layer at `~/.flown/brain/{project_id}/`. \
It holds the project's durable knowledge — decisions, requirements, constraints, \
architecture — as Markdown pages, read and written through the REST API below. \
flown-server is memory-native, so this section *is* the read/write contract: there is no \
per-project `BRAIN.md` to consult, and you reach the brain over `curl` to {base_url}.\n\n\
The brain is not a passive archive you touch only when told. It is **this project's \
persistent memory**, and using it is part of every task — across both discussion and code.\n\n\
### Working rhythm\n\n\
- **At the start — load the brain.** When a task lands, first read the brain: list pages, \
then read the relevant ones before designing or coding. Don't work against a blank slate \
when the brain already holds the answer.\n\
- **In flight — capture as it surfaces, immediately.** The moment a decision, requirement, \
constraint, or durable insight appears — in conversation or in code — write it to the brain \
right then, via the write API. Proactively and immediately; don't batch it to \"later\" and \
don't wait to be asked.\n\
- **When you overturn a past conclusion** — append a `kind: reversal` timeline entry to the \
relevant page, so the chain of evidence shows the change of mind.\n\n\
### What belongs in the brain\n\n\
The test: **will this still matter in six months, and is it hard to reconstruct from the \
code itself?** Yes → write it into the brain. No → leave it in the code and the commit \
message. Pure implementation details, and anything readable straight from the code and git \
history, do not belong in the brain.\n\n\
### Data model\n\n\
**Root pages** — six fixed project-level pages (no timeline; history carried by git):\n\
`background` · `architecture` · `flow` · `mindmap` · `stack` · `roadmap`. Rewrite one \
wholesale when the project's overall positioning / architecture / stack / roadmap shifts.\n\n\
**Pages** (`pages/*.md`) — incremental knowledge, one of five categories: \
`project` · `concept` · `decision` · `person` · `reference`. Each page = \
**compiled_truth** (a rewritable \"current best understanding\") + **timeline** (an \
append-only chain of evidence). Rewrite compiled_truth and the write API appends a \
`kind: decision` timeline entry in the same call — the understanding can never change \
without a trace. Lifecycle status: `active` / `draft` / `archived`; day-to-day read only \
`active` pages.\n\n\
Reference other pages with `[[page-id]]`. Write the body in the user's working language; \
keep technical identifiers (ids, slugs, field names, paths) verbatim. There is no validator \
— correctness is guaranteed by the REST API being the only write path.\n\n\
### Brain REST API (`B` = `{base_url}`, `P` = `{project_id}`)\n\n\
All routes take `?project=P`. Pass JSON bodies with `-H 'Content-Type: application/json'`. \
Fields are camelCase.\n\n\
**Read:**\n\
- List pages + root page index: `GET $B/api/brain/pages?project=$P`\n\
- Read a page:            `GET $B/api/brain/pages/<id>?project=$P`\n\
- Read a root page:       `GET $B/api/brain/root/<slug>?project=$P` \
(slug ∈ background/architecture/flow/mindmap/stack/roadmap)\n\
- Check links resolve:    `GET $B/api/brain/links?project=$P`\n\n\
**Write** (every mutation is correct-by-construction):\n\
- Create a page: `POST $B/api/brain/pages?project=$P` \
`-d '{{\"id\":\"my-decision\",\"title\":\"My Decision\",\"category\":\"decision\",\"compiledTruth\":\"We chose X.\"}}'`\n\
- Rewrite truth (+ timeline entry): `PUT $B/api/brain/pages/<id>/truth?project=$P` \
`-d '{{\"body\":\"new truth\",\"summary\":\"why it changed\"}}'`\n\
- Append timeline: `POST $B/api/brain/pages/<id>/timeline?project=$P` \
`-d '{{\"kind\":\"evidence\",\"summary\":\"benchmark confirmed\"}}'` \
(kind ∈ decision/evidence/reversal/note)\n\
- Set tags:      `PATCH $B/api/brain/pages/<id>/tags?project=$P` `-d '{{\"tags\":[\"a\",\"b\"]}}'`\n\
- Archive a page: `DELETE $B/api/brain/pages/<id>?project=$P`\n\
- Rewrite a root page: `PUT $B/api/brain/root/<slug>?project=$P` `-d '{{\"body\":\"# Title …\"}}'`\n\
- Rebuild index: `POST $B/api/brain/reindex?project=$P`\n\n\
Use a shell helper to avoid repeating the base: \
`B={base_url}; P={project_id}; curl \"$B/api/brain/pages?project=$P\"`.\n",
        project_id = project_id,
        base_url = base_url,
    )
}

fn parse_thinking_level(s: &str) -> ThinkingLevel {
    match s.to_ascii_lowercase().as_str() {
        "minimal" => ThinkingLevel::Minimal,
        "low" => ThinkingLevel::Low,
        "medium" => ThinkingLevel::Medium,
        "high" => ThinkingLevel::High,
        "xhigh" => ThinkingLevel::XHigh,
        _ => ThinkingLevel::Off,
    }
}

/// Extract the session id from a freshly-opened Session without depending on
/// a private accessor. We rely on build_context path instead in practice;
/// this helper reads metadata via the storage trait.
fn session_session_id(session: &Session) -> String {
    // SessionMetadata is accessible via the storage trait's metadata().
    session.storage().metadata().id.clone()
}
