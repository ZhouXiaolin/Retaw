use std::collections::{BTreeMap, HashMap};
use std::process::Stdio;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

use super::types::{McpServerInfo, McpServerStatus, ToolInfo};

#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct McpConfig {
    #[serde(default, rename = "mcpServers")]
    pub mcp_servers: BTreeMap<String, McpServerConfig>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpServerConfig {
    #[serde(default)]
    pub r#type: Option<String>,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub disabled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct McpTool {
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default, rename = "inputSchema")]
    pub input_schema: Value,
}

#[derive(Debug, thiserror::Error)]
pub enum McpError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("mcp server '{0}' not configured")]
    ServerNotConfigured(String),
    #[error("mcp server '{0}' is disabled")]
    ServerDisabled(String),
    #[error("mcp server '{0}' closed stdout")]
    ServerClosed(String),
    #[error("mcp server '{server}' returned error for {method}: {error}")]
    JsonRpc {
        server: String,
        method: String,
        error: Value,
    },
    #[error("mcp response for {method} from '{server}' did not include result")]
    MissingResult { server: String, method: String },
    #[error("invalid mcp tool name: {0}")]
    InvalidToolName(String),
    #[error("mcp server '{0}' is not connected")]
    ServerNotConnected(String),
}

#[derive(Debug)]
pub struct McpManager {
    configs: BTreeMap<String, McpServerConfig>,
    clients: HashMap<String, McpClient>,
    errors: HashMap<String, String>,
    /// Whether `connect_all` has run at least once. Backs the lazy
    /// `ensure_connected()` so the global singleton can defer spawning the
    /// (heavy) MCP child processes until the first harness build / call.
    connected: bool,
}

impl McpManager {
    pub fn new(configs: BTreeMap<String, McpServerConfig>) -> Self {
        Self {
            configs,
            clients: HashMap::new(),
            errors: HashMap::new(),
            connected: false,
        }
    }

    #[allow(dead_code)]
    pub fn from_config(config: McpConfig) -> Self {
        Self::new(config.mcp_servers)
    }

    #[allow(dead_code)]
    pub fn configs(&self) -> &BTreeMap<String, McpServerConfig> {
        &self.configs
    }

    #[allow(dead_code)]
    pub fn is_connected(&self, name: &str) -> bool {
        self.clients.contains_key(name)
    }

    pub async fn connect(&mut self, name: &str) -> Result<(), McpError> {
        let config = self
            .configs
            .get(name)
            .cloned()
            .ok_or_else(|| McpError::ServerNotConfigured(name.to_string()))?;
        if config.disabled {
            return Err(McpError::ServerDisabled(name.to_string()));
        }

        let client = McpClient::connect(name, &config).await?;
        self.errors.remove(name);
        self.clients.insert(name.to_string(), client);
        Ok(())
    }

    pub async fn connect_all(&mut self) {
        let names = self
            .configs
            .iter()
            .filter(|(_, config)| !config.disabled)
            .map(|(name, _)| name.clone())
            .collect::<Vec<_>>();

        for name in names {
            if let Err(error) = self.connect(&name).await {
                self.errors.insert(name, error.to_string());
            }
        }
        self.connected = true;
    }

    /// Idempotent lazy connect for the global singleton. Spawns and
    /// initializes all configured (non-disabled) MCP servers the first time
    /// it is called; a no-op afterwards.
    pub async fn ensure_connected(&mut self) {
        if !self.connected {
            self.connect_all().await;
        }
    }

    /// Whether `connect_all` has run at least once (manager-level readiness).
    /// For per-server connection state use `is_connected(name)`.
    pub fn all_connected(&self) -> bool {
        self.connected
    }

    /// Toggle a server's `disabled` flag in-memory and bring the live client
    /// into line: enabling connects it lazily (if the manager has already done
    /// its initial `connect_all` pass), disabling tears the client down so its
    /// tools drop out of `tools_grouped_by_server` immediately. The child
    /// process is reaped by the `kill_on_drop` on `McpClient::_child`.
    ///
    /// `set_disabled` only flips the in-memory config; persisting the change to
    /// `~/.flown/config.json` is the caller's job (the global manager is a
    /// process-wide singleton, not the config authority).
    pub async fn set_disabled(&mut self, name: &str, disabled: bool) -> Result<(), McpError> {
        let config = self
            .configs
            .get_mut(name)
            .ok_or_else(|| McpError::ServerNotConfigured(name.to_string()))?;

        if config.disabled == disabled {
            return Ok(());
        }
        config.disabled = disabled;

        if disabled {
            // Drop the live client (if any). Removing it from the map ends the
            // child via kill_on_drop; a server that was never connected is a no-op.
            self.clients.remove(name);
            self.errors.remove(name);
            return Ok(());
        }

        // Enabling: only connect if the manager has already warmed up. Before
        // the initial `connect_all`, an enable is just a config flip — the
        // server will be picked up when something first asks for tools.
        if !self.connected {
            return Ok(());
        }
        // `connect` re-reads `config.disabled` (now false), so it proceeds.
        if let Err(error) = self.connect(name).await {
            self.errors.insert(name.to_string(), error.to_string());
        }
        Ok(())
    }

    /// Read-only view of a server's config so callers (the toggle route) can
    /// check existence / current disabled state without holding the lock across
    /// an await.
    pub fn server_disabled(&self, name: &str) -> Option<bool> {
        self.configs.get(name).map(|c| c.disabled)
    }

    pub fn server_info(&self) -> Vec<McpServerInfo> {
        self.configs
            .iter()
            .map(|(name, config)| {
                if let Some(client) = self.clients.get(name) {
                    return McpServerInfo {
                        name: name.clone(),
                        status: McpServerStatus::Connected,
                        command: config.command.clone(),
                        args: config.args.clone(),
                        tool_count: client.tools.len(),
                        error: None,
                        disabled: config.disabled,
                    };
                }
                if let Some(error) = self.errors.get(name) {
                    return McpServerInfo {
                        name: name.clone(),
                        status: McpServerStatus::Error,
                        command: config.command.clone(),
                        args: config.args.clone(),
                        tool_count: 0,
                        error: Some(error.clone()),
                        disabled: config.disabled,
                    };
                }
                McpServerInfo {
                    name: name.clone(),
                    status: McpServerStatus::Disconnected,
                    command: config.command.clone(),
                    args: config.args.clone(),
                    tool_count: 0,
                    error: None,
                    disabled: config.disabled,
                }
            })
            .collect()
    }

    pub fn tool_infos(&self) -> Vec<ToolInfo> {
        let mut tools = Vec::new();
        for (server_name, client) in &self.clients {
            for tool in &client.tools {
                let name = format!("mcp__{server_name}__{}", tool.name);
                tools.push(ToolInfo {
                    name: name.clone(),
                    label: name,
                    description: tool.description.clone().unwrap_or_default(),
                    input_schema: tool.input_schema.clone(),
                    source: Some(format!("mcp:{server_name}")),
                });
            }
        }
        tools.sort_by(|left, right| left.name.cmp(&right.name));
        tools
    }

    /// Connected servers and the tools each exposes, keyed by server name —
    /// the shape the synthetic-MCP-skill generator consumes (one skill per
    /// server). The per-tool `name` here is the raw MCP tool name (no
    /// `mcp__server__` prefix), so the synthesized skill can both document it
    /// and pass it straight to `call_tool_named`.
    pub fn tools_grouped_by_server(&self) -> Vec<(String, Vec<McpTool>)> {
        let mut groups: Vec<(String, Vec<McpTool>)> = self
            .clients
            .iter()
            .map(|(server, client)| (server.clone(), client.tools.clone()))
            .collect();
        groups.sort_by(|a, b| a.0.cmp(&b.0));
        groups
    }

    /// Call a tool by `(server, tool)` pair — the variant the HTTP route uses.
    /// Validates against the live client so callers get `ServerNotConnected`
    /// before the JSON-RPC round-trip if the server isn't up.
    pub async fn call_tool_named(
        &mut self,
        server: &str,
        tool: &str,
        arguments: Value,
    ) -> Result<String, McpError> {
        let client = self
            .clients
            .get_mut(server)
            .ok_or_else(|| McpError::ServerNotConnected(server.to_string()))?;
        client.call_tool(tool, arguments).await
    }

    pub async fn call_tool(
        &mut self,
        full_name: &str,
        arguments: Value,
    ) -> Result<String, McpError> {
        let Some(rest) = full_name.strip_prefix("mcp__") else {
            return Err(McpError::InvalidToolName(full_name.to_string()));
        };
        let Some((server_name, tool_name)) = rest.split_once("__") else {
            return Err(McpError::InvalidToolName(full_name.to_string()));
        };
        let client = self
            .clients
            .get_mut(server_name)
            .ok_or_else(|| McpError::ServerNotConnected(server_name.to_string()))?;
        client.call_tool(tool_name, arguments).await
    }
}

#[derive(Debug)]
struct McpClient {
    name: String,
    _child: Child,
    stdin: ChildStdin,
    reader: Lines<BufReader<ChildStdout>>,
    next_id: u64,
    tools: Vec<McpTool>,
}

impl McpClient {
    async fn connect(name: &str, config: &McpServerConfig) -> Result<Self, McpError> {
        let mut command = Command::new(&config.command);
        command
            .args(&config.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        for (key, value) in &config.env {
            command.env(key, value);
        }

        let mut child = command.spawn()?;
        let stdin = child.stdin.take().expect("mcp stdin was not captured");
        let stdout = child.stdout.take().expect("mcp stdout was not captured");
        let reader = BufReader::new(stdout).lines();
        let mut client = Self {
            name: name.to_string(),
            _child: child,
            stdin,
            reader,
            next_id: 1,
            tools: Vec::new(),
        };

        client.initialize().await?;
        client.tools = client.fetch_tools().await?;
        Ok(client)
    }

    async fn initialize(&mut self) -> Result<(), McpError> {
        self.request(
            "initialize",
            json!({
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {
                    "name": "flown-coding-agent",
                    "version": env!("CARGO_PKG_VERSION"),
                },
            }),
        )
        .await?;
        self.notify("notifications/initialized", json!({})).await
    }

    async fn fetch_tools(&mut self) -> Result<Vec<McpTool>, McpError> {
        let result = self.request("tools/list", json!({})).await?;
        Ok(serde_json::from_value(
            result.get("tools").cloned().unwrap_or_else(|| json!([])),
        )?)
    }

    async fn call_tool(&mut self, tool_name: &str, arguments: Value) -> Result<String, McpError> {
        let result = self
            .request(
                "tools/call",
                json!({
                    "name": tool_name,
                    "arguments": arguments,
                }),
            )
            .await?;
        Ok(mcp_tool_result_text(&result))
    }

    async fn request(&mut self, method: &str, params: Value) -> Result<Value, McpError> {
        let id = self.next_id;
        self.next_id += 1;
        let request = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        self.write_message(request).await?;

        loop {
            let Some(line) = self.reader.next_line().await? else {
                return Err(McpError::ServerClosed(self.name.clone()));
            };
            if line.trim().is_empty() {
                continue;
            }
            let response: Value = serde_json::from_str(&line)?;
            if response.get("id").and_then(Value::as_u64) != Some(id) {
                continue;
            }
            if let Some(error) = response.get("error") {
                return Err(McpError::JsonRpc {
                    server: self.name.clone(),
                    method: method.to_string(),
                    error: error.clone(),
                });
            }
            return response
                .get("result")
                .cloned()
                .ok_or_else(|| McpError::MissingResult {
                    server: self.name.clone(),
                    method: method.to_string(),
                });
        }
    }

    async fn notify(&mut self, method: &str, params: Value) -> Result<(), McpError> {
        self.write_message(json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        }))
        .await
    }

    async fn write_message(&mut self, message: Value) -> Result<(), McpError> {
        let mut line = serde_json::to_string(&message)?;
        line.push('\n');
        self.stdin.write_all(line.as_bytes()).await?;
        self.stdin.flush().await?;
        Ok(())
    }
}

fn mcp_tool_result_text(result: &Value) -> String {
    result
        .get("content")
        .and_then(Value::as_array)
        .map(|content| {
            content
                .iter()
                .filter_map(|block| block.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
        })
        .filter(|texts| !texts.is_empty())
        .map(|texts| texts.join("\n"))
        .unwrap_or_else(|| result.to_string())
}
