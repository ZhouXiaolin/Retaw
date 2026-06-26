import { AppProvider } from "./store/app";
import { AppShell } from "./layout/AppShell";

export default function App() {
  return (
    <AppProvider>
      <AppShell />
    </AppProvider>
  );
}
