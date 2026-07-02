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
    AgentHarness, AgentHarnessOptions, AgentHarnessResources, JsonlSessionCreateOptions,
    JsonlSessionListOptions, JsonlSessionMetadata, JsonlSessionRepo, Session, SessionRepo,
    SystemPromptConfig,
};
use flown_ai::{Model, ThinkingLevel, get_model, register_built_in_api_providers};
use flown_brain::BrainStore;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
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
    /// JSONL path for each live conversation (parallel to `harnesses`). Lets a
    /// subagent run link back to its parent's conversation without the parent
    /// agent needing to know its own session path (it can't see it from its
    /// prompt). The run endpoint picks the currently-running harness as parent.
    session_paths: RwLock<HashMap<ConvKey, String>>,
    /// Global, shared MCP manager (lazy-connected). All harnesses' MCP
    /// capabilities are surfaced as virtual skills and reached over the HTTP
    /// bridge (`POST /api/mcp/{server}/call`) backed by this one instance, so
    /// the (heavy) MCP child processes live for the lifetime of the server
    /// rather than once per conversation.
    pub(crate) mcp: Arc<tokio::sync::Mutex<coding_core::mcp::McpManager>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
struct FlownConfig {
    #[serde(rename = "mcpServers")]
    mcp_servers: BTreeMap<String, McpServerConfig>,
    system_prompt_extra: String,
    /// Per-skill disable overrides managed from Settings → Skills. Each entry
    /// is a skill name (the `name` from its SKILL.md frontmatter, e.g.
    /// `tdd`). A skill present here is hidden from the system-prompt
    /// `<available_skills>` block and surfaced with `enabled: false` on the
    /// skill list. Absent ⇒ enabled. Persisted as a set so order is irrelevant.
    #[serde(rename = "skillsDisabled", default)]
    skills_disabled: HashSet<String>,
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
        // Build the global MCP manager from config but do NOT connect here —
        // MCP child processes are heavy and may not be needed at all.
        // `ensure_connected` fires lazily on the first harness build / call.
        let mcp_config = Self::load_flown_config_from(&config);
        let mcp = Arc::new(tokio::sync::Mutex::new(coding_core::mcp::McpManager::new(
            mcp_config.mcp_servers,
        )));
        Ok(Arc::new(Self {
            config,
            project_store,
            base_env,
            brain,
            harnesses: RwLock::new(HashMap::new()),
            session_paths: RwLock::new(HashMap::new()),
            mcp,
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

        // Cache the JSONL path so a subagent run can link back to this
        // conversation as its parent (see `resolve_parent_session_path`).
        self.session_paths.write().insert(
            ConvKey {
                project_id: project_id.to_string(),
                conv_id: conv_id.to_string(),
            },
            meta.path.clone(),
        );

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
        Ok(harness)
    }

    async fn build_coding_system_prompt(&self, cwd: &str) -> String {
        let config = self.load_flown_config();
        let context_files = coding_core::system_prompt::load_project_context_files(cwd);
        let skills = self.load_skills_raw(Some(cwd)).await;
        // Honour per-skill toggles: skills the user disabled in Settings →
        // Skills never reach the `<available_skills>` block. (MCP skills are
        // always kept — their enable/disable lives in the MCP config itself.)
        let skills = filter_enabled_skills(skills, &config.skills_disabled);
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

        // Load subagent templates alongside skills so the parent agent learns
        // how to delegate over the HTTP bridge. Same scan roots.
        let agents = self.load_agent_templates(Some(cwd)).await;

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
                agents,
                subagents_base_url: Some(base_url),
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

    /// Load the raw skills from disk (same source as the system prompt) and
    /// merge in the synthetic MCP skills. Errors are non-fatal — a
    /// missing/unreadable dir just yields no skills.
    async fn load_skills_raw(&self, cwd: Option<&str>) -> Vec<coding_core::skills::Skill> {
        let dirs = self.skills_dirs(cwd);
        let refs: Vec<&str> = dirs.iter().map(String::as_str).collect();
        let mut skills = coding_core::skills::load_skills(&refs)
            .await
            .unwrap_or_default();
        skills.extend(self.synthetic_mcp_skills(&self.config.base_url()).await);
        skills
    }

    /// Public read-only view of available skills for the slash-command menu
    /// and Settings → Skills. Unlike the system-prompt injection, this does
    /// **not** filter out skills flagged `disable-model-invocation`: the user
    /// can still pick them explicitly from the menu even if the model wouldn't
    /// auto-invoke them. `enabled` reflects the Settings → Skills toggle.
    ///
    /// Synthetic `mcp-*` skills are **excluded** here — they are an artifact
    /// of the MCP HTTP-bridge plumbing, not user-managed skills, and their
    /// on/off lives on the MCP server card (Settings → MCP). Surfacing them
    /// in both panels would double the management surface for one feature.
    pub async fn list_skills(&self, cwd: Option<&str>) -> Vec<crate::dto::SkillDto> {
        let disabled = self.load_flown_config().skills_disabled;
        self.load_skills_raw(cwd)
            .await
            .into_iter()
            .filter(|s| !is_synthetic_mcp_skill(&s.name))
            .map(|s| crate::dto::SkillDto {
                enabled: !disabled.contains(&s.name),
                name: s.name,
                description: s.description,
            })
            .collect()
    }

    /// Toggle a skill's enabled state: rewrite the `skillsDisabled` set in
    /// `~/.flown/config.json` and evict every cached harness so the next turn
    /// rebuilds its system prompt against the new set. Returns the skill's
    /// updated enabled state, or `None` when the skill name isn't known
    /// (caller maps that to a 404).
    pub async fn set_skill_enabled(
        &self,
        name: &str,
        enabled: bool,
    ) -> Result<Option<bool>, anyhow::Error> {
        let mut config = self.load_flown_config();
        // Refuse unknown skill names so a typo in the toggle can't silently
        // persist a dangling entry.
        let known = self
            .load_skills_raw(None)
            .await
            .iter()
            .any(|s| s.name == name);
        if !known {
            return Ok(None);
        }
        let changed = if enabled {
            config.skills_disabled.remove(name)
        } else {
            !config.skills_disabled.insert(name.to_string())
        };
        if changed {
            self.save_flown_config(&config)?;
            // Evict every live harness so the toggle applies on the next prompt
            // (system prompts are static per-harness, built once at open).
            self.evict_all();
        }
        Ok(Some(enabled))
    }

    /// Toggle an MCP server's enabled state. This is the "real" home for
    /// managing the synthetic `mcp-*` skills: disabling a server drops its
    /// tools (and therefore its synthetic skill) from the system prompt,
    /// whereas the per-skill toggle in Settings → Skills only applies to
    /// file-based skills. Persists `disabled` in
    /// `~/.flown/config.json` → `mcpServers.<name>.disabled`, flips the live
    /// manager client (connect on enable / tear down on disable), and evicts
    /// cached harnesses so the change shows up in the next turn's prompt.
    ///
    /// Returns the server's resulting enabled state, or `None` when the server
    /// name isn't configured (caller maps that to a 404).
    pub async fn set_mcp_server_disabled(
        &self,
        name: &str,
        disabled: bool,
    ) -> Result<Option<bool>, anyhow::Error> {
        let mut config = self.load_flown_config();
        let server_cfg = match config.mcp_servers.get_mut(name) {
            Some(c) => c,
            None => return Ok(None),
        };
        if server_cfg.disabled == disabled {
            return Ok(Some(!disabled));
        }
        server_cfg.disabled = disabled;
        self.save_flown_config(&config)?;

        // Bring the live client in line with the new config.
        {
            let mut mgr = self.mcp.lock().await;
            mgr.set_disabled(name, disabled).await?;
        }

        // Rebuild system prompts so the synthetic MCP skill appears/disappears.
        self.evict_all();
        Ok(Some(!disabled))
    }

    /// Synthesize one virtual skill per connected MCP server, so MCP
    /// capabilities are discovered the same way file-based skills are (a single
    /// line in `<available_skills>`, body read on demand) instead of each tool
    /// permanently occupying context. Each skill is written to a real temp file
    /// (so the `read` tool needs no changes) and instructs the agent to reach
    /// the server over the HTTP bridge `POST {base_url}/api/mcp/{server}/call`.
    ///
    /// Connects the global manager lazily on the first call.
    async fn synthetic_mcp_skills(&self, base_url: &str) -> Vec<coding_core::skills::Skill> {
        let env: Arc<dyn flown_agent::ExecutionEnv> = self.base_env.clone();
        let mut skills = Vec::new();

        let groups = {
            let mut mgr = self.mcp.lock().await;
            if mgr.configs().is_empty() {
                return skills;
            }
            mgr.ensure_connected().await;
            mgr.tools_grouped_by_server()
        };

        for (server_name, tools) in groups {
            let skill_name = sanitize_mcp_skill_name(&server_name);
            let description = mcp_skill_description(&server_name, &tools);
            let content = render_mcp_skill_body(
                &skill_name,
                &description,
                &server_name,
                &tools,
                base_url,
            );
            let file_path = match env.create_temp_file(Some(&skill_name), Some(".md")).await {
                Ok(p) => p,
                Err(e) => {
                    tracing::warn!("failed to create temp skill file for {server_name}: {e}");
                    continue;
                }
            };
            if let Err(e) = env.write_file(&file_path, content.as_bytes()).await {
                tracing::warn!("failed to write skill file for {server_name}: {e}");
                continue;
            }
            skills.push(coding_core::skills::Skill {
                name: skill_name,
                description,
                content,
                file_path,
                disable_model_invocation: None,
            });
        }
        skills
    }

    fn load_flown_config(&self) -> FlownConfig {
        Self::load_flown_config_from(&self.config)
    }

    /// Same as the instance method, but callable before `Self` exists
    /// (used from `AppState::new` to seed the global MCP manager).
    fn load_flown_config_from(config: &BackendConfig) -> FlownConfig {
        let path = config.data_dir.join("config.json");
        std::fs::read_to_string(path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default()
    }

    /// Persist the full flown config back to `~/.flown/config.json`. We
    /// round-trip through `serde_json::Value` so that any *other* keys the user
    /// keeps in config.json (e.g. `agent`, `providers`) survive untouched — we
    /// only rewrite the keys `FlownConfig` owns.
    fn save_flown_config(&self, config: &FlownConfig) -> Result<(), anyhow::Error> {
        let path = self.config.data_dir.join("config.json");
        let existing = std::fs::read_to_string(&path).unwrap_or_else(|_| "{}".to_string());
        let mut root: serde_json::Value =
            serde_json::from_str(&existing).unwrap_or_else(|_| serde_json::json!({}));
        let obj = root.as_object_mut().ok_or_else(|| {
            anyhow::anyhow!("config.json root is not an object; refusing to overwrite")
        })?;

        obj.insert(
            "skillsDisabled".to_string(),
            serde_json::to_value(&config.skills_disabled)?,
        );
        // Re-serialize mcpServers / system_prompt_extra too so a config that
        // only ever had those keys keeps them after a save (no-op when unchanged).
        obj.insert(
            "mcpServers".to_string(),
            serde_json::to_value(&config.mcp_servers)?,
        );
        obj.insert(
            "system_prompt_extra".to_string(),
            serde_json::Value::String(config.system_prompt_extra.clone()),
        );

        let pretty = serde_json::to_string_pretty(&root)?;
        std::fs::write(&path, pretty)?;
        Ok(())
    }

    /// Evict every cached harness. Used after a config change that affects the
    /// system prompt (e.g. a skill toggle) so the next prompt rebuilds against
    /// the new state.
    fn evict_all(&self) {
        self.harnesses.write().clear();
        self.session_paths.write().clear();
    }

    /// Drop a cached harness (e.g. after delete).
    pub fn evict(&self, project_id: &str, conv_id: &str) {
        let key = ConvKey {
            project_id: project_id.to_string(),
            conv_id: conv_id.to_string(),
        };
        self.harnesses.write().remove(&key);
        self.session_paths.write().remove(&key);
    }

    // ── Subagents ───────────────────────────────────────────────────────
    //
    // Subagents are headless single-turn harnesses spawned by the parent agent
    // over `POST /api/agents/run`. They run independently (their own in-memory
    // session, restricted tool set, custom system prompt from a template) and
    // return their final assistant text as the result. See
    // `coding_core::agents` for the template loader.

    /// Resolve the subagent template scan roots: always `~/.flown/agents`, plus
    /// a project-local `.claude/agents` when a `cwd` is given. Mirrors
    /// `skills_dirs`.
    fn agents_dirs(&self, cwd: Option<&str>) -> Vec<String> {
        let mut dirs = Vec::with_capacity(2);
        let home_agents_dir = home_dir()
            .map(|h| h.join(".flown").join("agents"))
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| ".flown/agents".to_string());
        dirs.push(home_agents_dir);
        if let Some(cwd) = cwd {
            dirs.push(
                std::path::Path::new(cwd)
                    .join(".claude")
                    .join("agents")
                    .to_string_lossy()
                    .to_string(),
            );
        }
        dirs
    }

    /// Load subagent templates from disk. Non-fatal: a missing/unreadable dir
    /// yields no templates.
    pub async fn load_agent_templates(
        &self,
        cwd: Option<&str>,
    ) -> Vec<coding_core::agents::AgentTemplate> {
        let dirs = self.agents_dirs(cwd);
        let refs: Vec<&str> = dirs.iter().map(String::as_str).collect();
        coding_core::agents::load_agent_templates(&refs)
            .await
            .unwrap_or_default()
    }

    /// List templates for the UI / `GET /api/agents`.
    pub async fn list_agent_templates(&self, cwd: Option<&str>) -> Vec<crate::dto::AgentDto> {
        self.load_agent_templates(cwd)
            .await
            .into_iter()
            .map(|a| crate::dto::AgentDto {
                name: a.name,
                description: a.description,
                tools: a.tools,
            })
            .collect()
    }

    /// Build a sub-harness for one delegation. A subagent is *just another
    /// conversation* — same JSONL session, same harness — the only differences
    /// from a normal conversation are a restricted tool set, a custom system
    /// prompt (the template body), and a `parent_session_path` linking it back
    /// to the conversation that spawned it (so the sidebar can hide it). The
    /// harness is cached like any other, so the frontend can open it as a tab,
    /// replay its history, and tail its live progress while the parent's `curl`
    /// blocks on the run.
    ///
    /// Returns the cached harness and the new conversation id.
    pub async fn build_subagent_harness(
        &self,
        template: &coding_core::agents::AgentTemplate,
        req: &crate::dto::AgentRunRequest,
    ) -> Result<(Arc<AgentHarness>, String)> {
        // Resolve the cwd: explicit request > server cwd.
        let cwd = req.cwd.clone().unwrap_or_else(|| {
            std::env::current_dir()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|_| ".".to_string())
        });

        // Resolve the project from cwd — subagents belong to the same project
        // as their parent, so their conversation lives in the same session repo.
        let project = self
            .project_store
            .list()
            .into_iter()
            .find(|p| p.cwd == cwd)
            .ok_or_else(|| anyhow::anyhow!("no project registered for cwd: {cwd}"))?;
        let repo = self.session_repo(&project.id)?;

        // Create a real, persisted conversation. `parent_session_path` links it
        // to the spawning conversation so the sidebar filters it out.
        let session = repo
            .create(JsonlSessionCreateOptions {
                id: None,
                cwd: cwd.clone(),
                parent_session_path: req.parent_session_path.clone(),
            })
            .await
            .context("creating subagent conversation")?;
        let conv_id = session_session_id(&session);

        // Resolve model: request > template frontmatter > server default.
        let model = req
            .model
            .as_ref()
            .and_then(|m| get_model(&m.provider, &m.model_id))
            .or_else(|| {
                template.model.as_ref().and_then(|spec| {
                    let (provider, model_id) = spec.split_once('/')?;
                    get_model(provider, model_id)
                })
            })
            .unwrap_or_else(Self::default_model);

        let thinking = req
            .thinking_level
            .as_deref()
            .or(template.thinking_level.as_deref())
            .map(parse_thinking_level)
            .unwrap_or(ThinkingLevel::Off);

        // Real env scoped to the chosen cwd.
        let env: Arc<RealEnv> = Arc::new(self.base_env.with_cwd(&cwd));
        let tool_env: Arc<dyn flown_agent::ExecutionEnv> = env.clone();
        let mut all_tools = coding_core::tools::built_in_coding_tools(tool_env.clone());

        // Apply the template's tool allowlist when present. Unknown names are
        // dropped; an empty resulting set keeps everything (defensive — an empty
        // allowlist is treated as "all" rather than stranding the subagent).
        if let Some(names) = &template.tools {
            let allowed: HashSet<&str> = names.iter().map(String::as_str).collect();
            let filtered: Vec<_> = all_tools
                .iter()
                .filter(|t| allowed.contains(t.name.as_str()))
                .cloned()
                .collect();
            if !filtered.is_empty() {
                all_tools = filtered;
            }
        }

        let options = AgentHarnessOptions {
            env: tool_env,
            session,
            tools: all_tools,
            resources: Some(AgentHarnessResources::default()),
            system_prompt: SystemPromptConfig::Static(template.content.clone()),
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

        // Cache it under its own ConvKey so the frontend can resolve the same
        // harness (history replay, live tail) via the normal conversation paths.
        let key = ConvKey {
            project_id: project.id.clone(),
            conv_id: conv_id.clone(),
        };
        self.harnesses.write().insert(key.clone(), harness.clone());

        Ok((harness, conv_id))
    }

    /// Resolve the project id for a cwd, if a project is registered for it.
    /// Used by the subagent run endpoint to scope parent resolution.
    pub fn resolve_project_for_cwd(&self, cwd: Option<&str>) -> Option<String> {
        let cwd = cwd?;
        self.project_store
            .list()
            .into_iter()
            .find(|p| p.cwd == cwd)
            .map(|p| p.id)
    }

    /// Find the conversation that spawned a subagent run, so the subagent's
    /// conversation can link back to it (and stay hidden from the sidebar).
    ///
    /// The parent agent's `curl` is a blocking bash call, so while the run is
    /// being served the parent harness is mid-turn (`phase == Turn`). Of all the
    /// live harnesses in the same project, exactly one is in that state — it's
    /// the parent. Returns its JSONL path, or `None` if no parent is running
    /// (e.g. a run triggered directly, not from an agent turn).
    pub async fn resolve_parent_session_path(&self, project_id: &str) -> Option<String> {
        // Snapshot the candidate (key, path, harness) tuples while holding the
        // locks, then drop the guards BEFORE awaiting `phase()` — a
        // parking_lot guard held across `.await` would make the handler's
        // future non-Send and break axum's `Handler` bound.
        let candidates: Vec<(String, Arc<AgentHarness>)> = {
            let paths = self.session_paths.read();
            let harnesses = self.harnesses.read();
            paths
                .iter()
                .filter(|(key, _)| key.project_id == project_id)
                .filter_map(|(key, path)| {
                    harnesses.get(key).map(|h| (path.clone(), h.clone()))
                })
                .collect()
        };
        for (path, harness) in candidates {
            if harness.phase().await != flown_agent::AgentHarnessPhase::Idle {
                return Some(path);
            }
        }
        None
    }
}

/// Build a skill name from an MCP server name: `mcp-<sanitized>`.
/// Skill names must be lowercase a-z / 0-9 / hyphens, no leading/trailing/
/// consecutive hyphens (see `coding_core::skills::validate_name`). Anything
/// outside that alphabet collapses to a single `-`, so e.g.
/// `android-emulator` → `mcp-android-emulator`, `Foo Bar` → `mcp-foo-bar`.
fn sanitize_mcp_skill_name(server_name: &str) -> String {
    let sanitized: String = server_name
        .trim()
        .to_ascii_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_lowercase() || c.is_ascii_digit() {
                c
            } else {
                '-'
            }
        })
        .collect();
    // Collapse runs of hyphens and trim the ends.
    let collapsed = sanitized
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    format!("mcp-{}", if collapsed.is_empty() { "server" } else { &collapsed })
}

/// Compose the skill `description` — a When-to-Use trigger, since that single
/// line in `<available_skills>` is what makes the model decide to read the body.
/// We mine the tools' own descriptions for the capability signal (their first
/// sentence is usually a crisp statement of what the tool does) and surface the
/// tool names as concrete triggers. Kept under MAX_DESCRIPTION_LENGTH (1024).
pub(crate) fn mcp_skill_description(
    server_name: &str,
    tools: &[coding_core::mcp::McpTool],
) -> String {
    // First sentence of each tool's description is the strongest signal.
    let capabilities: Vec<String> = tools
        .iter()
        .filter_map(|t| t.description.as_deref())
        .map(|d| d.split('.').next().unwrap_or(d).trim().to_string())
        .filter(|s| !s.is_empty())
        .take(3)
        .collect();
    let capability_clause = if capabilities.is_empty() {
        "exposes tools over MCP".to_string()
    } else {
        capabilities.join("; ")
    };
    let names: Vec<&str> = tools.iter().map(|t| t.name.as_str()).take(8).collect();
    let trigger = if names.is_empty() {
        String::new()
    } else {
        format!(" Triggers on: {}.", names.join(", "))
    };
    format!(
        "Use for the `{server_name}` MCP server — {capability_clause}.{trigger} \
         Read this skill for the call syntax, then invoke the tools over HTTP."
    )
}

/// Render a complete, valid `SKILL.md` for a synthetic MCP skill: YAML
/// frontmatter (name + description matching the in-memory `Skill`) followed by
/// the body (When to Use / Calling / Tools reference). The frontmatter is kept
/// consistent with the `Skill` struct fields so the temp file is a faithful
/// standalone skill, not an ad-hoc markdown blob.
fn render_mcp_skill_body(
    skill_name: &str,
    description: &str,
    server_name: &str,
    tools: &[coding_core::mcp::McpTool],
    base_url: &str,
) -> String {
    use std::fmt::Write as _;

    let mut out = String::new();
    // ── Frontmatter ──
    let _ = writeln!(out, "---");
    let _ = writeln!(out, "name: {skill_name}");
    // Quote the description — it contains commas / colons that would break
    // the naive single-line YAML parser in `parse_frontmatter`.
    let _ = writeln!(out, "description: {description:?}");
    let _ = writeln!(out, "allowed-tools:");
    let _ = writeln!(out, "  - \"Bash(curl:*)\"");
    let _ = writeln!(out, "  - \"Bash(jq:*)\"");
    let _ = writeln!(out, "  - \"Read\"");
    let _ = writeln!(out, "---\n");

    // ── Title ──
    let _ = writeln!(
        out,
        "# MCP server `{server_name}`\n\n\
        This skill wraps the `{server_name}` MCP server (`codegraph serve --mcp`-style \
        stdio server, reached here over the flown-server HTTP bridge). Its tools are \
        invoked with `POST {base_url}/api/mcp/{server_name}/call`. The response body is \
        the tool's text output, or `{{\"ok\":false,\"error\":\"...\"}}` on failure."
    );

    // ── When to Use ──
    let _ = writeln!(out, "## When to Use\n");
    let _ = writeln!(out, "{description}\n");
    let _ = writeln!(
        out,
        "When the task needs any of the `{server_name}` capabilities listed below, read this \
        file (you are here), then call the relevant tool over HTTP — do **not** try to run the \
        MCP server yourself.\n"
    );

    // ── Calling a tool ──
    let _ = writeln!(out, "## Calling a tool\n");
    let _ = writeln!(
        out,
        "```sh\n\
        curl -sS -X POST {base_url}/api/mcp/{server_name}/call \\\n\
          -H 'Content-Type: application/json' \\\n\
          -d '{{\"tool\":\"<tool_name>\",\"arguments\":{{...}}}}'\n\
        ```\n"
    );
    let _ = writeln!(
        out,
        "`arguments` must match the tool's schema (see below). Pipe through `jq` to \
        pull a field out of a large result. The full-name `mcp__{server_name}__<tool>` \
        is **not** used here — pass the bare `<tool_name>`.\n"
    );

    // ── Tools reference ──
    let _ = writeln!(out, "## Available tools ({})\n", tools.len());
    for tool in tools {
        let desc = tool.description.as_deref().unwrap_or("(no description)");
        let _ = writeln!(out, "### `{}`\n\n{}\n", tool.name, desc);
        if !tool.input_schema.is_null() {
            let schema = serde_json::to_string_pretty(&tool.input_schema)
                .unwrap_or_else(|_| tool.input_schema.to_string());
            let _ = writeln!(out, "**Arguments:**\n```json\n{schema}\n```\n");
        }
    }

    out
}

fn home_dir() -> Option<std::path::PathBuf> {
    std::env::var_os("HOME")
        .filter(|home| !home.is_empty())
        .map(std::path::PathBuf::from)
}

/// Drop skills the user disabled in Settings → Skills (by name) before they
/// reach the system-prompt `<available_skills>` block. Synthetic MCP skills
/// (`mcp-*`) are never disabled here — their lifecycle is owned by the MCP
/// config (`disabled: true` on a server), so toggling one off removes it from
/// the connected-tools set entirely.
fn filter_enabled_skills(
    skills: Vec<coding_core::skills::Skill>,
    disabled: &HashSet<String>,
) -> Vec<coding_core::skills::Skill> {
    skills
        .into_iter()
        .filter(|s| !disabled.contains(&s.name))
        .collect()
}

/// Whether a skill name is the synthetic wrapper generated for an MCP server
/// (see `sanitize_mcp_skill_name` → `mcp-<sanitized>`). These are kept in the
/// system-prompt path but hidden from Settings → Skills / the slash menu, since
/// their on/off is owned by the MCP server card.
fn is_synthetic_mcp_skill(name: &str) -> bool {
    name.starts_with("mcp-")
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

#[cfg(test)]
mod tests {
    use super::*;

    fn skill(name: &str) -> coding_core::skills::Skill {
        coding_core::skills::Skill {
            name: name.to_string(),
            description: format!("desc for {name}"),
            content: String::new(),
            file_path: String::new(),
            disable_model_invocation: None,
        }
    }

    #[test]
    fn filter_drops_disabled_skills() {
        let skills = vec![skill("tdd"), skill("triage"), skill("grilling")];
        let mut disabled = HashSet::new();
        disabled.insert("triage".to_string());
        let kept = filter_enabled_skills(skills, &disabled);
        let names: Vec<&str> = kept.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, vec!["tdd", "grilling"]);
    }

    #[test]
    fn filter_keeps_all_when_nothing_disabled() {
        let skills = vec![skill("tdd"), skill("triage")];
        let disabled = HashSet::new();
        let kept = filter_enabled_skills(skills, &disabled);
        assert_eq!(kept.len(), 2);
    }

    #[test]
    fn flown_config_round_trips_skills_disabled() {
        // skillsDisabled deserializes from a JSON array (serde's default for
        // HashSet), so a config written by save_flown_config can be read back.
        let raw = r#"{
            "skillsDisabled": ["tdd", "grilling"],
            "mcpServers": {},
            "system_prompt_extra": ""
        }"#;
        let config: FlownConfig = serde_json::from_str(raw).expect("parse");
        assert!(config.skills_disabled.contains("tdd"));
        assert!(config.skills_disabled.contains("grilling"));
        assert!(!config.skills_disabled.contains("triage"));

        // And re-serializes back to an array.
        let v = serde_json::to_value(&config.skills_disabled).unwrap();
        let arr = v.as_array().unwrap();
        assert_eq!(arr.len(), 2);
    }
}
