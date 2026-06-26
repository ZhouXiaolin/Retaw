// Left sidebar: New task / Search / Skills actions, a collapsible list of
// projects (each with its conversations), and a Settings entry pinned to the
// bottom. Surfaces the flown-server project + conversation REST API.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Plus,
  Search,
  Zap,
  Settings,
  ChevronRight,
  FolderOpen,
  MessageSquare,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { api, type Project, type Conversation } from "../lib/api";
import { useApp } from "../store/app";

export function Sidebar() {
  const { t } = useTranslation();
  const { state, dispatch } = useApp();
  const [projects, setProjects] = useState<Project[]>([]);
  const [convs, setConvs] = useState<Record<string, Conversation[]>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [creating, setCreating] = useState(false);

  // Stable refs so the non-memoized refresh callbacks read the latest state
  // without being recreated (and re-triggering their effects) on every render.
  const stateRef = useRef(state);
  stateRef.current = state;
  const convsRef = useRef(convs);
  convsRef.current = convs;

  const refreshProjects = async () => {
    try {
      const list = await api.listProjects();
      setProjects(list);
      // If the active cwd maps to a project, make sure it's expanded and its
      // conversations are loaded so the sidebar reflects the current chat on
      // reopen (rebuilt from projects.json + the project's session files).
      const activeCwd = stateRef.current.activeCwd;
      const match = list.find((p) => p.cwd === activeCwd);
      if (match) {
        setExpanded((s) => ({ ...s, [match.id]: true }));
        if (!convsRef.current[match.id]) {
          void refreshConversations(match.id);
        }
      }
    } catch (e) {
      console.warn("list projects failed", e);
    }
  };

  useEffect(() => {
    void refreshProjects();
  }, []);

  // When the project index may have changed (a new project was created by
  // picking a directory or sending in a fresh cwd), re-fetch projects.json.
  const projectTouched = state.projectTouchedAt;
  useEffect(() => {
    if (projectTouched > 0) {
      void refreshProjects();
    }
  }, [projectTouched]);

  // Refresh the conversation list for a project (used after a turn ends, when
  // the backend may have written a new session title).
  const refreshConversations = useCallback(async (projectId: string) => {
    try {
      const list = await api.listConversations(projectId);
      setConvs((s) => ({ ...s, [projectId]: list }));
    } catch (e) {
      console.warn("list conversations failed", e);
    }
  }, []);

  // When a turn completes the backend derives/updates the session title;
  // re-fetch the active project's conversations so the sidebar reflects it.
  const touched = state.conversationTouchedAt;
  const activeProject = state.projectId;
  useEffect(() => {
    if (touched > 0 && activeProject) {
      void refreshConversations(activeProject);
    }
  }, [touched, activeProject, refreshConversations]);

  const openProject = async (p: Project) => {
    setExpanded((s) => ({ ...s, [p.id]: !s[p.id] }));
    dispatch({ type: "set_active_cwd", cwd: p.cwd });
    if (!convs[p.id]) {
      await refreshConversations(p.id);
    }
  };

  const newTask = () => {
    if (projects.length === 0) {
      setCreating(true);
      return;
    }
    // Lazy creation: don't hit the backend or add a sidebar row yet. The
    // conversation (and its sidebar entry) is created on the first prompt,
    // which doubles as the entry's title (derived by the backend).
    dispatch({ type: "new_task" });
  };

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-[var(--color-hairline)] bg-[var(--color-surface-soft)]">
      {/* Action column — vertical stack, hover-select treatment (no fill). */}
      <div className="flex flex-col gap-0.5 p-2">
        <SidebarButton icon={<Plus size={15} />} label={t("sidebar.newTask")} onClick={newTask} />
        <SidebarButton icon={<Search size={15} />} label={t("sidebar.search")} />
        <SidebarButton icon={<Zap size={15} />} label={t("sidebar.skills")} />
      </div>

      {creating && (
        <NewProjectForm
          onCancel={() => setCreating(false)}
          onCreated={async (p) => {
            setCreating(false);
            await refreshProjects();
            setExpanded((s) => ({ ...s, [p.id]: true }));
            dispatch({ type: "set_active_cwd", cwd: p.cwd });
          }}
        />
      )}

      {/* Project list */}
      <div className="flex-1 overflow-y-auto px-2 pb-4">
        <SectionLabel>{t("sidebar.projects")}</SectionLabel>
        {projects.length === 0 && (
          <p className="px-2 py-1 text-[13px] text-[var(--color-muted-soft)]">
            No projects yet — create one to start.
          </p>
        )}
        {projects.map((p) => (
          <div key={p.id} className="mb-0.5">
            <ProjectRow
              project={p}
              expanded={!!expanded[p.id]}
              onClick={() => openProject(p)}
            />
            {expanded[p.id] && (
              <div className="ml-3 border-l border-[var(--color-hairline)] pl-2">
                {(convs[p.id] ?? []).map((c) => (
                  <ConversationRow
                    key={c.id}
                    conv={c}
                    active={
                      state.projectId === p.id && state.conversationId === c.id
                    }
                    onClick={() =>
                      dispatch({
                        type: "select_conversation",
                        projectId: p.id,
                        conversationId: c.id,
                        cwd: c.cwd,
                      })
                    }
                  />
                ))}
                {convs[p.id] && convs[p.id].length === 0 && (
                  <p className="px-2 py-1 text-[12px] text-[var(--color-muted-soft)]">
                    No conversations.
                  </p>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Settings pinned to bottom */}
      <div className="border-t border-[var(--color-hairline)] p-2">
        <SidebarButton
          icon={<Settings size={15} />}
          label={t("sidebar.settings")}
          onClick={() => dispatch({ type: "open_settings" })}
        />
      </div>
    </aside>
  );
}

function SidebarButton({
  icon,
  label,
  onClick,
  primary,
}: {
  icon: React.ReactNode;
  label: string;
  onClick?: () => void;
  primary?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={`group flex w-full items-center gap-2 rounded-[var(--radius-md)] px-2.5 py-1.5 text-left text-[13px] font-medium transition-colors ${
        primary
          ? "text-[var(--color-ink)]"
          : "text-[var(--color-muted)]"
      } hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)] focus:bg-[var(--color-surface-card)] focus:text-[var(--color-ink)] focus:outline-none`}
    >
      <span className="shrink-0 transition-colors group-hover:text-[var(--color-primary)] group-focus:text-[var(--color-primary)]">
        {icon}
      </span>
      <span className="truncate">{label}</span>
    </button>
  );
}

function ProjectRow({
  project,
  expanded,
  onClick,
}: {
  project: Project;
  expanded: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="flex w-full items-center gap-1.5 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-[13px] font-medium text-[var(--color-body-strong)] hover:bg-[var(--color-surface-card)]"
    >
      <ChevronRight
        size={13}
        className={`shrink-0 text-[var(--color-muted-soft)] transition-transform ${expanded ? "rotate-90" : ""}`}
      />
      <FolderOpen size={13} className="shrink-0 text-[var(--color-muted)]" />
      <span className="truncate">{project.name}</span>
    </button>
  );
}

function ConversationRow({
  conv,
  active,
  onClick,
}: {
  conv: Conversation;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex w-full items-center gap-1.5 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-[12px] ${
        active
          ? "bg-[var(--color-surface-card)] text-[var(--color-ink)]"
          : "text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
      }`}
    >
      <MessageSquare size={12} className="shrink-0 opacity-60" />
      <span className="truncate">{conv.name ?? conv.id.slice(0, 8)}</span>
    </button>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="px-2 py-1 text-[11px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]">
      {children}
    </p>
  );
}

function NewProjectForm({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (p: Project) => void;
}) {
  const [name, setName] = useState("");
  const [cwd, setCwd] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    if (!name.trim() || !cwd.trim()) {
      setErr("Name and directory are required.");
      return;
    }
    try {
      const p = await api.ensureProject(cwd.trim());
      onCreated(p);
    } catch (e) {
      setErr(String(e));
    }
  };

  return (
    <div className="mx-2 mb-2 rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-2">
      <input
        autoFocus
        placeholder="Project name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        className="mb-1 w-full rounded-[var(--radius-sm)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] px-2 py-1 text-[13px] outline-none focus:border-[var(--color-primary)]"
      />
      <input
        placeholder="Working directory (cwd)"
        value={cwd}
        onChange={(e) => setCwd(e.target.value)}
        className="w-full rounded-[var(--radius-sm)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] px-2 py-1 text-[13px] outline-none focus:border-[var(--color-primary)]"
      />
      {err && <p className="mt-1 text-[11px] text-[var(--color-error)]">{err}</p>}
      <div className="mt-2 flex gap-1">
        <button
          onClick={submit}
          className="flex-1 rounded-[var(--radius-sm)] bg-[var(--color-primary)] px-2 py-1 text-[12px] font-medium text-[var(--color-on-primary)] hover:bg-[var(--color-primary-active)]"
        >
          Create
        </button>
        <button
          onClick={onCancel}
          className="rounded-[var(--radius-sm)] px-2 py-1 text-[12px] text-[var(--color-muted)] hover:bg-[var(--color-surface-card)]"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
