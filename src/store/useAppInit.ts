// App-level side effects that used to live inside the AppProvider component.
// The store itself is pure state + actions; these effects run once at the top
// of the tree (see App.tsx → useAppInit()) and wire async loads / DOM / global
// key handling into store actions. Each effect subscribes to only the slice it
// cares about so streaming-delta churn never re-triggers them.
import { useEffect } from "react";
import { api } from "../lib/api";
import { useAppStore } from "./app";

export function useAppInit() {
  // 1. Load runtime config once on mount.
  useEffect(() => {
    let cancelled = false;
    api
      .config()
      .then((config) => {
        if (!cancelled) useAppStore.getState().setRuntimeConfig(config);
      })
      .catch((e) => console.warn("load config failed", e));
    return () => {
      cancelled = true;
    };
  }, []);

  // 2. Skills come from ~/.flown/skills (+ <cwd>/.claude/skills). Refetched when
  //    the active cwd changes so project-local skills surface in the menu.
  const activeCwd = useAppStore((s) => s.activeCwd);
  useEffect(() => {
    let cancelled = false;
    api
      .skills(activeCwd ?? undefined)
      .then((skills) => {
        if (!cancelled) useAppStore.getState().setSkills(skills);
      })
      .catch((e) => console.warn("load skills failed", e));
    return () => {
      cancelled = true;
    };
  }, [activeCwd]);

  // 3. Apply the user's theme preference to <html data-theme>. "auto" follows
  //    prefers-color-scheme and re-applies live when the OS theme changes; the
  //    listener cleans up on theme change / unmount.
  const theme = useAppStore((s) => s.ui.theme);
  useEffect(() => {
    const root = document.documentElement;
    if (theme !== "auto") {
      root.dataset.theme = theme;
      return;
    }
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      root.dataset.theme = media.matches ? "dark" : "light";
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);

  // 4. Global Esc handler for branch-preview mode: pressing Esc cancels the
  //    temporary crop and restores the main branch (no backend write happened).
  //    Active only while a branch preview is in flight; otherwise Esc is left
  //    for other affordances (e.g. closing overlays).
  const branchFromEntryId = useAppStore((s) => s.branchFromEntryId);
  useEffect(() => {
    if (branchFromEntryId === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        useAppStore.getState().cancelBranchPreview();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [branchFromEntryId]);
}
