# Retaw

A warm-canvas desktop agent client. React + Tauri frontend over a Rust
(`flown-server`) backend that wraps the `flown-ai` / `flown-agent` libraries —
an axum HTTP/SSE server running on a dedicated tokio runtime **inside** the
Tauri app, with the agent's `FileSystem`/`Shell` bound to the real OS.

## Architecture

```
┌─────────────────────────────┐     HTTP + SSE (loopback)    ┌──────────────────────────┐
│  Frontend (React, Vite)     │  ─────────────────────────▶ │  flown-server (axum)     │
│  - Tailwind v4 design tokens│   /api/projects, conversations│  - RealEnv (fs + bash)    │
│  - framer-motion chat flow  │   /api/.../prompt (SSE)       │  - AgentHarness per conv │
│  - axios + fetch SSE        │  ◀───────────────────────── │  - Project index (JSON)   │
└─────────────────────────────┘                              └──────────────────────────┘
                                          ▲
                       dedicated tokio runtime ("bleep-backend"), spawned from lib.rs
```

**Layers:**

- **`flown-server/src/server`** (`flown-server` crate) — the whole backend.
  `start_backend(BackendConfig)` builds the axum router, opens `~/.flown` as
  the data root, and serves REST + SSE. Modules: `env` (real `FileSystem` +
  `Shell`), `project` (JSON index at `~/.flown/projects.json`, one `sessions/`
  subtree per project via `JsonlSessionRepo`), `state` (live `AgentHarness`
  cache, resumed from `Session::build_context`), `bridge` (`HarnessEvent` →
  flat SSE JSON), `routes` (handlers).

- **`src-tauri`** (`retaw_lib`) — a thin Tauri shell. `run()` creates a
  multi-threaded runtime, spawns `flown_server::start_backend` on it, and keeps
  the handle alive for the app lifetime. No business logic here.

- **`src/`** — React frontend. Design tokens from `design.md` live in
  `index.css` (`@theme`). `lib/api.ts` (axios REST), `lib/sse.ts` (fetch SSE
  parser), `store/app.tsx` (shared chat state), `layout/` (Sidebar/AppShell),
  `features/promptbox` (StatusLine + auto-growing PromptBox),
  `features/chat` (useChat SSE hook, ChatView, MessageItem).

## Run

```bash
bun install

# Frontend dev server (proxies /api → 127.0.0.1:47821)
bun run dev

# Backend smoke test (starts the server, exercises the REST surface)
cargo run -p flown-server --example smoke

# Full desktop app (starts backend runtime + window)
bun run tauri dev
```

A provider API key is read from the environment, e.g. `DEEPSEEK_API_KEY=...`
(convention `{PROVIDER_UPPER}_API_KEY`; Anthropic/OpenAI use their built-in
vars). Settings-stored keys are a follow-up.

## Data layout

```
~/.flown/
  projects.json              # { projects: [{ id, name, cwd, createdAt }] }
  projects/<id>/sessions/    # cwd-bucketed jsonl trees (one file = one chat)
```
