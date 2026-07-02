import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  VariableSizeList,
  type ListChildComponentProps,
  type ListOnItemsRenderedProps,
  type ListOnScrollProps,
} from "react-window";
import { MessageItem } from "./MessageItem";
import type { ChatEntry } from "../../store/app";

const ESTIMATED_ROW_HEIGHT = 96;
const OVERSCAN_COUNT = 8;
const ROW_HEIGHT_EPSILON = 2;
const BOTTOM_STICKY_PX = 80;

interface ChatVirtualListProps {
  entries: ChatEntry[];
}

interface RowData {
  entriesRef: React.MutableRefObject<ChatEntry[]>;
  setRowHeight: (index: number, height: number) => void;
}

export function ChatVirtualList({ entries }: ChatVirtualListProps) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const size = useElementSize(container);
  const listRef = useRef<VariableSizeList>(null);
  const outerRef = useRef<HTMLDivElement | null>(null);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  // Lazy-initialized so the Map isn't rebuilt on every render.
  const rowHeights = useRef<Map<number, number> | null>(null);
  if (rowHeights.current === null) rowHeights.current = new Map();
  const scrollFrame = useRef<number | null>(null);
  const followBottom = useRef(true);
  const suppressNextScroll = useRef(false);
  const previousEntryCount = useRef(0);

  const getItemSize = useCallback(
    (index: number) => rowHeights.current!.get(index) ?? ESTIMATED_ROW_HEIGHT,
    [],
  );

  const isNearBottom = useCallback(() => {
    const outer = outerRef.current;
    if (!outer) return true;
    return outer.scrollHeight - outer.scrollTop - outer.clientHeight <= BOTTOM_STICKY_PX;
  }, []);

  const handleScroll = useCallback(
    ({ scrollDirection, scrollOffset, scrollUpdateWasRequested }: ListOnScrollProps) => {
      if (scrollUpdateWasRequested || suppressNextScroll.current) {
        suppressNextScroll.current = false;
        return;
      }

      if (scrollDirection === "backward") {
        followBottom.current = false;
        return;
      }

      const outer = outerRef.current;
      if (!outer) return;
      followBottom.current = isNearBottom() || scrollOffset + outer.clientHeight >= outer.scrollHeight - BOTTOM_STICKY_PX;
    },
    [isNearBottom],
  );

  // Commit a measured row height to the cache immediately and tell react-window
  // to recompute layout from that index. Called from a Row useLayoutEffect, so
  // react-window's class-based forceUpdate (via resetAfterIndex(.., true))
  // updates the inner element's height within the same commit, before paint.
  // That keeps the scrollable height in sync with the real content, which is
  // what lets stickToBottom land on the true bottom instead of a stale one that
  // the browser clamps against. Returns whether the height actually changed.
  const commitRowHeight = useCallback((index: number, height: number) => {
    const rounded = Math.ceil(height);
    const previous = rowHeights.current!.get(index);
    if (previous !== undefined && Math.abs(previous - rounded) < ROW_HEIGHT_EPSILON) return false;
    rowHeights.current!.set(index, rounded);
    listRef.current?.resetAfterIndex(index, true);
    return true;
  }, []);

  // Pin the scroller to its real bottom. Used both synchronously from Row's
  // useLayoutEffect (during streaming) and from a deferred rAF (appends). The
  // row-height cache is committed before this runs, so the inner element's
  // height already reflects the real content and the browser won't clamp
  // scrollTop short of the newest line.
  const stickToBottom = useCallback(() => {
    const outer = outerRef.current;
    if (!outer) return;
    outer.scrollTop = outer.scrollHeight;
  }, []);

  const scheduleScrollToBottom = useCallback((force = false) => {
    // Read entries via the ref (not the closure-captured `entries`) so this
    // callback — which is created once and memoized on [stickToBottom] — sees
    // the current length instead of the initial empty list.
    if ((!force && !followBottom.current) || entriesRef.current.length === 0 || scrollFrame.current !== null) return;

    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = null;
      suppressNextScroll.current = true;
      followBottom.current = true;
      stickToBottom();
    });
  }, [stickToBottom]);

  const setRowHeight = useCallback(
    (index: number, height: number) => {
      const streaming = Boolean(entriesRef.current[entriesRef.current.length - 1]?.streaming);
      const changed = commitRowHeight(index, height);
      // While streaming, scroll right away (still inside Row's useLayoutEffect,
      // so before paint) — deferring to a rAF leaves us a frame behind the
      // newest growth and the last line gets clipped.
      if (changed && streaming) {
        suppressNextScroll.current = true;
        followBottom.current = true;
        stickToBottom();
      }
    },
    [commitRowHeight, stickToBottom],
  );

  const handleItemsRendered = useCallback(
    ({ visibleStopIndex }: ListOnItemsRenderedProps) => {
      if (visibleStopIndex >= entries.length - 1 || isNearBottom()) {
        followBottom.current = true;
      }
    },
    [entries.length, isNearBottom],
  );

  const itemData = useMemo<RowData>(() => ({ entriesRef, setRowHeight }), [setRowHeight]);
  const lastEntry = entries[entries.length - 1];
  const lastEntryRenderKey = lastEntry
    ? `${lastEntry.id}:${lastEntry.kind}:${lastEntry.text.length}:${lastEntry.streaming ? 1 : 0}`
    : "";
  const shouldStickToLatest = Boolean(lastEntry?.streaming);

  useLayoutEffect(() => {
    if (!entries.length) {
      previousEntryCount.current = 0;
      return;
    }

    const appended = entries.length > previousEntryCount.current;
    previousEntryCount.current = entries.length;
    if (appended || shouldStickToLatest) scheduleScrollToBottom(true);
  }, [entries.length, lastEntryRenderKey, scheduleScrollToBottom, shouldStickToLatest]);

  useEffect(() => {
    if (!entries.length) return;
    listRef.current?.resetAfterIndex(entries.length - 1, true);
    scheduleScrollToBottom(shouldStickToLatest);
  }, [entries.length, lastEntryRenderKey, scheduleScrollToBottom, shouldStickToLatest]);

  // Imperative pruning of the ref-based height cache when the list shrinks —
  // the standard pattern for ref caches, not derived render state.
  useEffect(() => {
    for (const index of rowHeights.current!.keys()) {
      // react-doctor-disable-next-line no-event-handler
      if (index >= entries.length) rowHeights.current!.delete(index);
    }
    listRef.current?.resetAfterIndex(Math.max(0, entries.length - 1), false);
  }, [entries.length]);

  useEffect(() => {
    scheduleScrollToBottom(shouldStickToLatest);
  }, [entries, scheduleScrollToBottom, shouldStickToLatest]);

  // Unmount cleanup only; [] is correct — scrollFrame is a stable ref.
  // react-doctor-disable-next-line exhaustive-deps
  useEffect(() => {
    return () => {
      if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
    };
  }, []);

  // react-window renders its own outer scroller with inline overflow styles
  // and exposes it via outerRef. Tag it with the chat's primary scrollbar
  // treatment (Tier 1+ in index.css) — the only scroll surface in the whole
  // app that earns full presence. The list creates/destroys this element as
  // it mounts, so we sync the class here rather than passing a className the
  // library would ignore. See index.css `.chat-scroller`.
  useEffect(() => {
    const outer = outerRef.current;
    if (outer) outer.classList.add("chat-scroller");
  });

  return (
    <div ref={setContainer} className="h-full w-full">
      {size.height > 0 && size.width > 0 ? (
        <VariableSizeList
          ref={listRef}
          height={size.height}
          width={size.width}
          itemCount={entries.length}
          itemData={itemData}
          itemSize={getItemSize}
          estimatedItemSize={ESTIMATED_ROW_HEIGHT}
          overscanCount={OVERSCAN_COUNT}
          outerRef={outerRef}
          onScroll={handleScroll}
          onItemsRendered={handleItemsRendered}
        >
          {Row}
        </VariableSizeList>
      ) : null}
    </div>
  );
}

const Row = memo(function Row({ index, style, data }: ListChildComponentProps<RowData>) {
  const rowRef = useRef<HTMLDivElement>(null);
  const entry = data.entriesRef.current[index];

  useLayoutEffect(() => {
    const node = rowRef.current;
    if (!node) return;

    const measure = () => data.setRowHeight(index, node.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [data, index, entry]);

  if (!entry) return null;

  return (
    <div style={style}>
      {/* The ref sits on the padding wrapper so the measured height INCLUDES
          the row's vertical padding. Measuring only the inner MessageItem left
          the row shorter than it actually rendered, so each row overflowed
          into its neighbours and the later-rendered rows (higher in z-order)
          swallowed the copy/fork buttons on earlier messages. Keep this ref on
          the padded element whenever the padding changes. */}
      <div ref={rowRef} className="mx-auto w-full max-w-3xl px-6 py-3">
        <MessageItem entry={entry} />
      </div>
    </div>
  );
});

function useElementSize(node: HTMLElement | null) {
  const [size, setSize] = useState({ width: 0, height: 0 });

  useLayoutEffect(() => {
    if (!node) return;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      setSize({ width: rect.width, height: rect.height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);

  return size;
}
