// DataView — the multi-dimensional table (多维表格) main-region surface.
//
// Mounted in AppShell when `state.activeView === "data"`. Owns nothing itself;
// it routes between the home screen (table list + quick-create) and the table
// editor based on the store's `dataScreen`. The actual screens own their own
// local UI state; this is a thin switch so AppShell's AnimatePresence stays
// stable.
import { useDataStore } from "./store";
import { HomeScreen } from "./home/HomeScreen";
import { TableEditor } from "./editor/TableEditor";

export function DataView() {
  const screen = useDataStore((s) => s.dataScreen);
  const activeTableId = useDataStore((s) => s.activeTableId);
  const activeTable = useDataStore((s) =>
    s.activeTableId ? s.tables[s.activeTableId] : undefined,
  );

  if (screen === "editor" && activeTable) {
    return <TableEditor key={activeTableId} table={activeTable} />;
  }
  return <HomeScreen />;
}
