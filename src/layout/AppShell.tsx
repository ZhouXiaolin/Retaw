// AppShell: sidebar + main region. The main region has two layouts:
//   - empty state: a centered PromptBox over a quiet greeting
//   - conversation: the PromptBox docks to the bottom and a ChatView fills the
//     space above it
// The PromptBox uses framer-motion `layout` so it animates between the two.
// Named import of motion (used for layout/fade animations); LazyMotion isn't
// worth the behavior change for these entry-screen transitions.
// react-doctor-disable-next-line use-lazy-motion
import { motion, AnimatePresence } from "framer-motion";
import { useTranslation } from "react-i18next";
import { useCallback } from "react";
import { useShallow } from "zustand/react/shallow";
import { open } from "@tauri-apps/plugin-dialog";
import { Sidebar } from "./Sidebar";
import { PromptBox } from "../features/promptbox/PromptBox";
import { ChatView } from "../features/chat/ChatView";
import { useChat } from "../features/chat/useChat";
import { useConversationHistory } from "../features/chat/useConversationHistory";
import { BranchTreePanel } from "../features/branches/BranchTreePanel";
import { SettingsOverlay } from "../features/settings/SettingsOverlay";
import { DataView } from "../features/data/DataView";
import { useAppStore } from "../store/app";
import { api } from "../lib/api";

export function AppShell() {
  const { t } = useTranslation();
  const {
    streaming,
    activeCwd,
    contextTokens,
    activeView,
    models,
    model,
    setActiveCwd,
    touchProjects,
  } = useAppStore(
    useShallow((s) => ({
      streaming: s.streaming,
      activeCwd: s.activeCwd,
      contextTokens: s.contextTokens,
      activeView: s.activeView,
      models: s.models,
      model: s.model,
      setActiveCwd: s.setActiveCwd,
      touchProjects: s.touchProjects,
    })),
  );

  const pickDirectory = useCallback(async () => {
    try {
      const selected = await open({ directory: true, multiple: false });
      if (typeof selected !== "string" || !selected.trim()) return;

      const cwd = selected.trim();
      // Ensure the project exists for this cwd (creating + persisting to
      // projects.json) so a later send lands in the right project, and so the
      // sidebar can list it.
      const project = await api.ensureProject(cwd).catch((e) => {
        console.warn("ensure project failed", e);
        return null;
      });
      setActiveCwd(cwd);
      if (project) {
        touchProjects();
        const currentProjectId = useAppStore.getState().projectId;
        if (currentProjectId && currentProjectId !== project.id) {
          await api.updateProject(currentProjectId, { cwd }).catch((e) => {
            console.warn("update project cwd failed", e);
          });
        }
      }
    } catch (e) {
      console.warn("pick directory failed", e);
    }
  }, [setActiveCwd, touchProjects]);

  const { send, stop } = useChat({ onNeedDirectory: pickDirectory });
  // Reload the transcript whenever the active conversation changes (incl.
  // switching back to one whose turn streamed in the background).
  useConversationHistory();
  const hasConversation = !!activeCwd;
  const currentModel = models.find(
    (m) =>
      m.provider === model.model?.provider &&
      m.id === model.model?.modelId,
  );

  // Common status props. Model/thinking are driven from ~/.flown/config.json;
  // the context % comes from the backend's token estimate (set on history load
  // and compaction), falling back to a tiny default before any turn runs.
  const contextWindow = currentModel?.contextWindow ?? 1_000_000;
  const contextPct =
    contextTokens != null
      ? Math.min(100, (contextTokens / contextWindow) * 100)
      : undefined;
  const statusProps = {
    busy: streaming,
    onStop: stop,
    cwd: activeCwd ?? undefined,
    gitBranch: activeCwd ? "master" : undefined,
    contextPct,
    contextWindow,
    onPickDirectory: pickDirectory,
  };

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--color-canvas)]">
      <Sidebar />

      <main className="relative flex h-full flex-1 flex-col">
        <AnimatePresence mode="wait">
          {activeView === "data" ? (
            <motion.div
              key="data"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              className="flex h-full flex-col"
            >
              <DataView />
            </motion.div>
          ) : hasConversation ? (
            <motion.div
              key="chat"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              className="flex h-full flex-col"
            >
              <div className="flex-1 overflow-hidden">
                <ChatView />
              </div>
              <motion.div
                layout
                className="shrink-0 px-6 pb-[1.625rem] pt-2"
                transition={{ type: "spring", stiffness: 380, damping: 32 }}
              >
                <div className="mx-auto w-full max-w-3xl">
                  <PromptBox
                    onSend={send}
                    popoverPlacement="above"
                    {...statusProps}
                  />
                </div>
              </motion.div>
            </motion.div>
          ) : (
            <motion.div
              key="empty"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              className="flex h-full flex-col items-center justify-center px-6"
            >
              <motion.h1
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4 }}
                className="font-display mb-1 text-center text-[36px] leading-tight text-[var(--color-ink)]"
              >
                {t("empty.greeting")}
              </motion.h1>
              <motion.p
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 0.1, duration: 0.4 }}
                className="mb-8 text-[14px] text-[var(--color-muted)]"
              >
                {t("prompt.placeholder")}
              </motion.p>
              <motion.div
                layout
                className="w-full max-w-2xl"
                transition={{ type: "spring", stiffness: 380, damping: 32 }}
              >
                <PromptBox onSend={send} autoFocus {...statusProps} />
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {/* Branch/fork tree drawer — overlays the main region's right edge. */}
      <BranchTreePanel />
      <SettingsOverlay />
    </div>
  );
}
