import { AppProvider } from "./store/app";
import { AppShell } from "./layout/AppShell";
import { SubagentTabsProvider } from "./features/chat/SubagentTabs";

export default function App() {
  return (
    <AppProvider>
      <SubagentTabsProvider>
        <AppShell />
      </SubagentTabsProvider>
    </AppProvider>
  );
}
