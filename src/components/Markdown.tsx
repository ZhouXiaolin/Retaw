// Markdown renderer for chat entries. It keeps Retaw's warm editorial surface,
// while code fences opt into syntax highlighting, KaTeX math, and Mermaid.
import { memo, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import rust from "highlight.js/lib/languages/rust";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

hljs.registerLanguage("bash", bash);
hljs.registerLanguage("sh", bash);
hljs.registerLanguage("css", css);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("html", xml);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("js", javascript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("md", markdown);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("rs", rust);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("ts", typescript);
hljs.registerLanguage("yaml", yaml);
hljs.registerLanguage("yml", yaml);

const INLINE_STREAMING_LIMIT = 1_200;
const STREAMING_BLOCK_CACHE_LIMIT = 96;
const tokenCache = new Map<string, ReactNode[]>();
// Cache of highlighted HTML keyed by `len:hash(code):lang`. A growing code
// block re-highlights on every frame; the previous render's prefix is almost
// always a cache hit, so the common case is a ~0.17ms map lookup.
const highlightCache = new Map<string, string>();
let mermaidTheme: "light" | "dark" | null = null;

function markdownCacheKey(text: string) {
  return `${text.length}:${hashString(text)}`;
}

function hashString(text: string) {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash) ^ text.charCodeAt(i);
  }
  return hash >>> 0;
}

function getCachedMarkdownKey(text: string, index: number) {
  return `${index}:${markdownCacheKey(text)}`;
}

// Read a CSS custom property off <html>, trimmed. Falls back to `fallback`
// when the var isn't resolvable (SSR-style early read, missing theme).
function cssVar(name: string, fallback: string) {
  if (typeof window === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return v || fallback;
}

function currentTheme(): "light" | "dark" {
  if (typeof document === "undefined") return "light";
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

async function renderMermaid(id: string, source: string) {
  const { default: mermaid } = await import("mermaid");
  // Re-initialize whenever the app theme flips so diagrams read against the
  // active canvas (mermaid bakes the theme into the SVG at render time).
  const theme = currentTheme();
  if (mermaidTheme !== theme) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "base",
      themeVariables: {
        background: cssVar("--color-canvas", "#faf9f5"),
        primaryColor: cssVar("--color-surface-card", "#efe9de"),
        primaryTextColor: cssVar("--color-ink", "#141413"),
        primaryBorderColor: cssVar("--color-hairline", "#e6dfd8"),
        lineColor: cssVar("--color-primary", "#cc785c"),
        secondaryColor: cssVar("--color-surface-soft", "#f5f0e8"),
        tertiaryColor: cssVar("--color-surface-cream-strong", "#e8e0d2"),
        fontFamily: "Inter, sans-serif",
      },
    });
    mermaidTheme = theme;
  }
  return mermaid.render(id, source);
}

const components: Components = {
  code({ className, children, ...props }) {
    const lang = /language-([^\s]+)/.exec(className ?? "")?.[1]?.toLowerCase();
    const raw = String(children).replace(/\n$/, "");
    const isBlock = Boolean(className);

    if (isBlock && lang === "mermaid") {
      return <MermaidBlock source={raw} />;
    }

    if (!isBlock) {
      return (
        <code
          className="rounded-[var(--radius-xs)] bg-[var(--color-surface-card)] px-1 py-0.5 font-mono text-[0.85em] text-[var(--color-ink)]"
          {...props}
        >
          {children}
        </code>
      );
    }

    return <DeferredHighlightedCode raw={raw} lang={lang} className={className} props={props} />;
  },
  pre({ children }) {
    return (
      <pre className="scrollbar-inset my-3 overflow-x-auto rounded-[var(--radius-lg)] border border-[var(--color-surface-dark-elevated)] bg-[var(--color-surface-dark)] p-4 text-[var(--color-on-dark)]">
        {children}
      </pre>
    );
  },
  a({ children, href }) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className="text-[var(--color-primary)] underline-offset-2 hover:underline"
      >
        {children}
      </a>
    );
  },
  table({ children }) {
    return (
      <div className="scrollbar-inset my-3 overflow-x-auto rounded-[var(--radius-md)] border border-[var(--color-hairline)]">
        <table className="min-w-full border-collapse text-left text-[14px]">{children}</table>
      </div>
    );
  },
  th({ children }) {
    return (
      <th className="border-b border-[var(--color-hairline)] bg-[var(--color-surface-soft)] px-3 py-2 font-medium text-[var(--color-ink)]">
        {children}
      </th>
    );
  },
  td({ children }) {
    return <td className="border-b border-[var(--color-hairline-soft)] px-3 py-2">{children}</td>;
  },
};

interface MarkdownProps {
  children: string;
  streaming?: boolean;
}

export const Markdown = memo(function Markdown({ children, streaming = false }: MarkdownProps) {
  const blocks = useMemo(() => splitMarkdownBlocks(children, streaming), [children, streaming]);

  return (
    <div className="prose-retaw max-w-none text-[15px] leading-relaxed text-[var(--color-body)] [&>*:first-child]:mt-0 [&_p]:my-2 [&_ul]:my-2 [&_ol]:my-2 [&_li]:my-0.5 [&_h1]:mt-4 [&_h1]:mb-2 [&_h1]:font-display [&_h1]:text-[22px] [&_h2]:mt-4 [&_h2]:mb-2 [&_h2]:font-display [&_h2]:text-[18px] [&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:font-display [&_h3]:text-[16px] [&_blockquote]:border-l-2 [&_blockquote]:border-[var(--color-hairline)] [&_blockquote]:pl-3 [&_blockquote]:text-[var(--color-muted)] [&_.katex-display]:scrollbar-inset [&_.katex-display]:overflow-x-auto [&_.katex-display]:overflow-y-hidden [&_.katex-display]:py-2">
      {blocks.map((block, index) => {
        if (block.kind === "markdown") {
          const key = getCachedMarkdownKey(block.text, index);
          return <MarkdownBlock key={key} text={block.text} />;
        }
        if (block.kind === "streaming-code") {
          return <StreamingHighlightedCode key="streaming-code" code={block.code} lang={block.lang} />;
        }
        return <StreamingTextBlock key="streaming-tail" text={block.text} />;
      })}
    </div>
  );
});

const MarkdownBlock = memo(function MarkdownBlock({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[rehypeKatex]}
      components={components}
    >
      {text}
    </ReactMarkdown>
  );
});

type MarkdownRenderBlock =
  | { kind: "markdown"; text: string }
  | { kind: "streaming-code"; code: string; lang?: string }
  | { kind: "streaming-text"; text: string };

function splitMarkdownBlocks(text: string, streaming: boolean): MarkdownRenderBlock[] {
  if (!streaming) return text ? [{ kind: "markdown", text }] : [];

  const stableEnd = findStableMarkdownBoundary(text);
  const stable = text.slice(0, stableEnd);
  const live = text.slice(stableEnd);
  const blocks: MarkdownRenderBlock[] = [];

  for (const block of stable.split(/(?<=\n\n)/)) {
    if (block) blocks.push({ kind: "markdown", text: block });
  }

  if (live) blocks.push(parseStreamingBlock(live));
  return blocks;
}

function parseStreamingBlock(text: string): Exclude<MarkdownRenderBlock, { kind: "markdown" }> {
  const fence = /(^|\n)(```|~~~)([^\n]*)\n?/.exec(text);
  if (!fence || (fence.index ?? 0) > 0) return { kind: "streaming-text", text };

  const marker = fence[2];
  const codeStart = (fence.index ?? 0) + fence[0].length;
  return {
    kind: "streaming-code",
    lang: fence[3]?.trim().split(/\s+/)[0]?.toLowerCase(),
    code: stripClosingFence(text.slice(codeStart), marker),
  };
}

function stripClosingFence(code: string, marker: string) {
  return code.replace(new RegExp(`\\n${escapeRegExp(marker)}\\s*$`), "");
}

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findStableMarkdownBoundary(text: string) {
  if (!text) return 0;

  const lastParagraphBreak = text.lastIndexOf("\n\n");
  const latestFence = Math.max(text.lastIndexOf("```"), text.lastIndexOf("~~~"));
  const currentBlockStart = lastParagraphBreak >= 0 ? lastParagraphBreak + 2 : 0;

  if (latestFence >= currentBlockStart || countFenceMarkers(text) % 2 === 1) {
    return currentBlockStart;
  }

  if (lastParagraphBreak >= 0) return lastParagraphBreak + 2;
  return 0;
}

function countFenceMarkers(text: string) {
  return (text.match(/(^|\n)(```|~~~)/g) ?? []).length;
}

// A streaming code fence rendered as a *closed* block: dark frame + syntax
// highlighting, exactly like a finished code block, with content filled in as
// it streams. This keeps the three streaming standards:
//   - 0 render stall: the whole block can't be split into independent line
//     highlights (hljs spans cross line boundaries on block comments / template
//     literals), so we re-highlight the full block — but throttled to once per
//     few new lines. Between re-highlights the freshly streamed lines render as
//     a plain-text tail; the dark theme makes the plain→highlighted transition
//     visually seamless. A 400-line block re-highlights in ~4ms, and that
//     happens only every few frames, not every token.
//   - fade-in: new content arrives continuously inside an already-highlighted
//     block, and the block itself fades/slides in once when it first opens.
//   - smooth scrolling: untouched — ChatVirtualList still pins to bottom.
const STREAMING_CODE_RELIGHT_LINES = 4;

function StreamingHighlightedCode({ code, lang }: { code: string; lang?: string }) {
  // The highlighted prefix, expressed as the number of complete lines it
  // covers (`committed.newlines` = how many '\n' the highlighted region
  // includes). We re-highlight only once enough new lines arrive — cheaper
  // than re-highlighting every token — and stream the still-unsettled tail as
  // plain text. The dark theme makes the plain→highlighted transition seamless.
  const [committed, setCommitted] = useState<{ html: string; newlines: number }>(() => ({
    html: highlightCodeCached(code, lang),
    newlines: countNewlines(code),
  }));

  useEffect(() => {
    const newlines = countNewlines(code);
    if (newlines - committed.newlines < STREAMING_CODE_RELIGHT_LINES) return;
    const prefix = sliceThroughNewline(code, newlines - 1);
    // `committed` is NOT derived state — it's a deliberately-lagging highlight
    // cache: the highlighted prefix intentionally trails the streaming text and
    // only re-highlights once enough new lines accumulate (see STREAMING_CODE_RELIGHT_LINES).
    // react-doctor-disable-next-line no-derived-state, no-chain-state-updates
    setCommitted({
      html: highlightCodeCached(prefix, lang),
      newlines: Math.max(0, newlines - 1),
    });
  }, [code, lang, committed.newlines]);

  // Everything after the last highlighted newline — the lines still streaming.
  const tail = sliceAfterNewline(code, committed.newlines);

  return (
    <pre className="streaming-code-block scrollbar-inset my-3 overflow-x-auto rounded-[var(--radius-lg)] border border-[var(--color-surface-dark-elevated)] bg-[var(--color-surface-dark)] p-4 text-[var(--color-on-dark)]">
      <code className="block font-mono text-[13px] leading-relaxed">
        {lang ? <span className="streaming-code-lang">{lang}{"\n"}</span> : null}
        {/* Trusted HTML: `committed.html` is produced by highlight.js from the
            code string, never from user-controlled markup. */}
        {/* react-doctor-disable-next-line dangerous-html-sink */}
        <span className="streaming-code-body" dangerouslySetInnerHTML={{ __html: committed.html }} />
        {tail ? <span className="streaming-code-tail">{tail}</span> : null}
      </code>
    </pre>
  );
}

function countNewlines(text: string) {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) count += 1;
  return count;
}

/** The text through (including) the `n`th '\n'. Returns the full text if there
 *  are fewer than `n + 1` newlines. Used to derive the highlighted prefix. */
function sliceThroughNewline(text: string, n: number) {
  if (n < 0) return "";
  let seen = -1;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      seen += 1;
      if (seen === n) return text.slice(0, i + 1);
    }
  }
  return text;
}

/** The text after the `n`th '\n' — i.e. everything past the highlighted prefix.
 *  These are the lines still streaming, rendered as plain text. */
function sliceAfterNewline(text: string, n: number) {
  if (n <= 0) return text;
  let seen = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      if (seen === n) return text.slice(i + 1);
      seen += 1;
    }
  }
  return "";
}

function StreamingTextBlock({ text }: { text: string }) {
  const nodes = useMemo(() => renderStreamingMarkdown(text), [text]);
  if (!text) return null;
  return <>{nodes}</>;
}

interface StreamingLine {
  content: string;
  marker?: string;
  type: "blank" | "blockquote" | "heading" | "list" | "paragraph";
}

function renderStreamingMarkdown(text: string): ReactNode[] {
  const clippedText = text.length > INLINE_STREAMING_LIMIT ? text.slice(-INLINE_STREAMING_LIMIT) : text;
  const prefix = text.length > INLINE_STREAMING_LIMIT ? text.slice(0, -INLINE_STREAMING_LIMIT) : "";
  const cached = tokenCache.get(clippedText);
  if (cached) return prefix ? [<span key="prefix">{prefix}</span>, ...cached] : cached;

  const nodes: ReactNode[] = [];
  const lines = clippedText.split("\n");
  let paragraph: string[] = [];
  let table: string[][] | null = null;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    const content = paragraph.join("\n");
    nodes.push(
      <p key={`p-${nodes.length}`} className="my-2 whitespace-pre-wrap">
        {/* renderInlineStreamingText returns plain (stateless) elements pushed
            into a cached array — no component identity to remount. */}
        {/* react-doctor-disable-next-line no-render-in-render */}
        {renderInlineStreamingText(content)}
      </p>,
    );
    paragraph = [];
  };

  const flushTable = () => {
    if (!table) return;
    nodes.push(<StreamingTable key={`tbl-${nodes.length}`} rows={table} />);
    table = null;
  };

  for (const line of lines) {
    const tableCells = parsePipeTableRow(line);
    if (tableCells) {
      flushParagraph();
      if (!isTableSeparatorRow(tableCells)) {
        table = table ?? [];
        const columns = table[0]?.length ?? tableCells.length;
        table.push(normalizeTableCells(tableCells, columns));
      }
      continue;
    }

    flushTable();
    const parsed = parseStreamingLine(line);
    if (parsed.type === "blank") {
      flushParagraph();
      continue;
    }

    if (parsed.type === "paragraph") {
      paragraph.push(parsed.content);
      continue;
    }

    flushParagraph();
    if (parsed.type === "heading") {
      nodes.push(
        <h3 key={`h-${nodes.length}`} className="mt-3 mb-1 font-display text-[16px]">
          {/* react-doctor-disable-next-line no-render-in-render */}
          {renderInlineStreamingText(parsed.content)}
        </h3>,
      );
      continue;
    }

    if (parsed.type === "blockquote") {
      nodes.push(
        <blockquote key={`bq-${nodes.length}`} className="border-l-2 border-[var(--color-hairline)] pl-3 text-[var(--color-muted)]">
          {/* react-doctor-disable-next-line no-render-in-render */}
          {renderInlineStreamingText(parsed.content)}
        </blockquote>,
      );
      continue;
    }

    nodes.push(
      <div key={`li-${nodes.length}`} className="my-0.5 flex gap-2 pl-1">
        <span className="select-none text-[var(--color-muted-soft)]">{parsed.marker}</span>
        <span className="min-w-0">
          {/* react-doctor-disable-next-line no-render-in-render */}
          {renderInlineStreamingText(parsed.content)}
        </span>
      </div>,
    );
  }
  flushTable();
  flushParagraph();

  tokenCache.set(clippedText, nodes);
  if (tokenCache.size > STREAMING_BLOCK_CACHE_LIMIT) {
    const oldest = tokenCache.keys().next().value;
    if (oldest) tokenCache.delete(oldest);
  }

  return prefix ? [<span key="prefix">{prefix}</span>, ...nodes] : nodes;
}


function parsePipeTableRow(line: string) {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return null;
  const rawCells = trimmed.replace(/^\|/, "").replace(/\|$/, "").split("|");
  if (rawCells.length < 2) return null;
  return rawCells.map((cell) => cell.trim());
}

function isTableSeparatorRow(cells: string[]) {
  return cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()));
}

function normalizeTableCells(cells: string[], columns: number) {
  if (cells.length === columns) return cells;
  if (cells.length > columns) return cells.slice(0, columns);
  return [...cells, ...Array.from({ length: columns - cells.length }, () => "")];
}

function StreamingTableCell({ cell, header = false }: { cell: string; header?: boolean }) {
  const content = useMemo(() => renderInlineStreamingText(cell), [cell]);
  if (header) {
    return (
      <th className="border-b border-[var(--color-hairline)] bg-[var(--color-surface-soft)] px-3 py-2 font-medium text-[var(--color-ink)]">
        {content}
      </th>
    );
  }
  return (
    <td className="border-b border-[var(--color-hairline-soft)] px-3 py-2 align-top">
      {content}
    </td>
  );
}


function StreamingTable({ rows }: { rows: string[][] }) {
  const columns = rows[0]?.length ?? 0;
  if (columns === 0) return null;
  const [header, ...body] = rows;

  return (
    <div className="scrollbar-inset my-3 overflow-x-auto rounded-[var(--radius-md)] border border-[var(--color-hairline)]">
      <table className="min-w-full table-fixed border-collapse text-left text-[14px]">
        <thead>
          <tr>
            {header.map((cell, index) => (
              <StreamingTableCell key={`h-${index}-${cell}`} cell={cell} header />
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, rowIndex) => (
            <tr key={`r-${rowIndex}`}>
              {row.map((cell, cellIndex) => (
                <StreamingTableCell key={`c-${cellIndex}-${cell}`} cell={cell} />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function parseStreamingLine(line: string): StreamingLine {
  if (!line.trim()) return { type: "blank", content: "" };

  const heading = /^(#{1,3})\s+(.*)$/.exec(line);
  if (heading) return { type: "heading", content: heading[2] };

  const blockquote = /^>\s?(.*)$/.exec(line);
  if (blockquote) return { type: "blockquote", content: blockquote[1] };

  const list = /^(\s*)([-*+] |\d+[.)] )(.*)$/.exec(line);
  if (list) return { type: "list", marker: list[2].trim(), content: list[3] };

  return { type: "paragraph", content: line };
}

function renderInlineStreamingText(text: string): ReactNode[] {
  const cached = tokenCache.get(text);
  if (cached) return cached;

  const nodes: ReactNode[] = [];
  const regex = /(`[^`]*`\s*)|(\[[^\]]+\]\([^\)]+\)\s*)|(https?:\/\/\S+\s*)|(\*\*[^*\n]+\*\*\s*)|(__[^_\n]+__\s*)|(~~[^~\n]+~~\s*)|(\*[^*\n]+\*\s*)|(_[^_\n]+_\s*)|(\S+\s*)/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text))) {
    const token = match[0];
    const key = `${nodes.length}-${token}`;
    if (match[1]) {
      const trimmed = token.trimEnd();
      const suffix = token.slice(trimmed.length);
      nodes.push(
        <code
          key={key}
          className="streaming-word rounded-[var(--radius-xs)] bg-[var(--color-surface-card)] px-1 py-0.5 font-mono text-[0.85em] text-[var(--color-ink)]"
        >
          {trimmed.slice(1, -1)}{suffix}
        </code>,
      );
      continue;
    }

    const markdownLink = /^\[([^\]]+)\]\(([^\)]+)\)(\s*)$/.exec(token);
    if (markdownLink) {
      nodes.push(
        <a
          key={key}
          href={markdownLink[2]}
          target="_blank"
          rel="noreferrer"
          className="streaming-word text-[var(--color-primary)] underline-offset-2 hover:underline"
        >
          {markdownLink[1]}{markdownLink[3]}
        </a>,
      );
      continue;
    }

    if (match[3]) {
      const { value, suffix } = splitTrailingWhitespace(token);
      nodes.push(
        <a
          key={key}
          href={value}
          target="_blank"
          rel="noreferrer"
          className="streaming-word text-[var(--color-primary)] underline-offset-2 hover:underline"
        >
          {value}{suffix}
        </a>,
      );
      continue;
    }

    const strong = /^(?:\*\*([^*\n]+)\*\*|__([^_\n]+)__)(\s*)$/.exec(token);
    if (strong) {
      nodes.push(
        <strong key={key} className="streaming-word font-semibold text-[var(--color-body-strong)]">
          {strong[1] ?? strong[2]}{strong[3]}
        </strong>,
      );
      continue;
    }

    const strike = /^~~([^~\n]+)~~(\s*)$/.exec(token);
    if (strike) {
      nodes.push(
        <del key={key} className="streaming-word">
          {strike[1]}{strike[2]}
        </del>,
      );
      continue;
    }

    const emphasis = /^(?:\*([^*\n]+)\*|_([^_\n]+)_)(\s*)$/.exec(token);
    if (emphasis) {
      nodes.push(
        <em key={key} className="streaming-word">
          {emphasis[1] ?? emphasis[2]}{emphasis[3]}
        </em>,
      );
      continue;
    }

    nodes.push(
      <span key={key} className="streaming-word">
        {token}
      </span>,
    );
  }

  tokenCache.set(text, nodes);
  if (tokenCache.size > STREAMING_BLOCK_CACHE_LIMIT) {
    const oldest = tokenCache.keys().next().value;
    if (oldest) tokenCache.delete(oldest);
  }
  return nodes;
}

function splitTrailingWhitespace(text: string) {
  const suffix = /\s*$/.exec(text)?.[0] ?? "";
  return { value: suffix ? text.slice(0, -suffix.length) : text, suffix };
}

function DeferredHighlightedCode({
  raw,
  lang,
  className,
  props,
}: {
  raw: string;
  lang?: string;
  className?: string;
  props: React.HTMLAttributes<HTMLElement>;
}) {
  // Highlight synchronously. An earlier version deferred this to a rAF to keep
  // the initial paint cheap, but that made the code block's height change after
  // mount — which in turn made react-window's row-height measurement (taken at
  // mount) stale, so subsequent rows overlapped this one and swallowed the
  // hover-action buttons on earlier messages. Highlighting is cheap (~4ms for
  // a 400-line block) and cached, so doing it inline keeps the row's height
  // stable from the first layout.
  const highlighted = highlightCode(raw, lang);

  return (
    <code
      className={`block font-mono text-[13px] leading-relaxed ${className ?? ""}`}
      {...props}
      {...(highlighted
        ? { dangerouslySetInnerHTML: { __html: highlighted } }
        : { children: raw })}
    />
  );
}

function highlightCode(code: string, lang?: string) {
  if (lang && hljs.getLanguage(lang)) {
    return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
  }
  return hljs.highlightAuto(code).value;
}

// Highlighted HTML for a streaming code block, memoized on the (code, lang)
// pair. The block grows token-by-token, so the previous frame's content is a
// near-always cache hit; we only pay the full hljs pass (~4ms for a 400-line
// block, measured) when the code string actually changes. LRU-evicted in step
// with the streaming token cache to bound memory.
function highlightCodeCached(code: string, lang?: string) {
  const key = `${markdownCacheKey(code)}:${lang ?? ""}`;
  const cached = highlightCache.get(key);
  if (cached) return cached;
  const html = highlightCode(code, lang);
  if (highlightCache.size > STREAMING_BLOCK_CACHE_LIMIT) {
    const oldest = highlightCache.keys().next().value;
    if (oldest) highlightCache.delete(oldest);
  }
  highlightCache.set(key, html);
  return html;
}

function MermaidBlock({ source }: { source: string }) {
  const rawId = useId();
  const id = `mermaid-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    renderMermaid(id, source)
      .then(({ svg }) => {
        if (!cancelled && ref.current) ref.current.innerHTML = svg;
      })
      .catch((error) => {
        if (!cancelled && ref.current) {
          ref.current.textContent = `Mermaid render error: ${String(error)}`;
        }
      });
    return () => {
      cancelled = true;
    };
  }, [id, source]);

  return (
    <div className="scrollbar-inset my-3 overflow-x-auto rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-4 text-[var(--color-muted)]">
      <div ref={ref} />
    </div>
  );
}
