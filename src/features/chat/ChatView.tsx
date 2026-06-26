// The conversation view is a thin shell around a react-window virtual list.
// Rows have dynamic heights (markdown, tool diffs, Mermaid), measured lazily.
//
// The react-window scroll container fills the whole main pane, so the
// scrollbar sits flush against the pane's right edge. Each row is itself
// centered with max-w-3xl so the message column stays narrow while the
// scrollbar lives in the wide gutter outside it.
import { ChatVirtualList } from "./ChatVirtualList";
import { useApp } from "../../store/app";

export function ChatView() {
  const { state } = useApp();

  return <ChatVirtualList entries={state.messages} />;
}
