import { AppShell } from "./layout/AppShell";
import { SubagentTabsProvider } from "./features/chat/SubagentTabs";
import { useAppInit } from "./store/useAppInit";

export default function App() {
  // App-level side effects (config/skills load, theme, global Esc) wired into
  // the store. Replaces the old AppProvider context wrapper.
  useAppInit();
  return (
    <SubagentTabsProvider>
      <AppShell />
    </SubagentTabsProvider>
  );
}
