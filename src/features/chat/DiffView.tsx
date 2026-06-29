import { memo, useMemo } from "react";

interface DiffRow {
  content: string;
  line: string;
  type: "add" | "remove" | "context";
}

export const DiffView = memo(function DiffView({
  diff,
  showLineNumbers = true,
}: {
  diff: string;
  showLineNumbers?: boolean;
}) {
  const rows = useMemo(() => parseDiffRows(diff), [diff]);

  return (
    <div className="scrollbar-inset overflow-x-auto rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-surface-soft)] py-2 font-mono text-[12px] leading-relaxed">
      {rows.map((row, index) => (
        <div
          key={`${index}-${row.line}`}
          className={`grid ${showLineNumbers ? "grid-cols-[3rem_minmax(0,1fr)] gap-3" : "grid-cols-[minmax(0,1fr)]"} px-3 ${diffLineClass(row.type)}`}
        >
          {showLineNumbers ? (
            <span className="select-none text-right text-[var(--color-muted-soft)]">{index + 1}</span>
          ) : null}
          <span className="whitespace-pre">
            <span className="select-none pr-2">
              {row.type === "add" ? "+" : row.type === "remove" ? "-" : " "}
            </span>
            {row.content}
          </span>
        </div>
      ))}
    </div>
  );
});

function parseDiffRows(diff: string): DiffRow[] {
  return diff
    .replace(/^<diff>/, "")
    .replace(/<\/diff>$/, "")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => {
      const type = line.startsWith("+") ? "add" : line.startsWith("-") ? "remove" : "context";
      return {
        line,
        type,
        content: line.slice(type === "context" && line.startsWith(" ") ? 1 : 1),
      };
    });
}

function diffLineClass(type: "add" | "remove" | "context") {
  switch (type) {
    case "add":
      return "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[color-mix(in_srgb,var(--color-success)_70%,var(--color-ink))]";
    case "remove":
      return "bg-[color-mix(in_srgb,var(--color-error)_10%,transparent)] text-[color-mix(in_srgb,var(--color-error)_72%,var(--color-ink))]";
    case "context":
      return "text-[var(--color-muted)]";
  }
}
