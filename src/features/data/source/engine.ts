// Source engine — periodically fetches values for `source`-typed fields and
// writes them into the store via `setSourceValue`.
//
// Design (see docs/design/formula-source-rule.md §4):
//   • Stateless sources, scheduled bindings: the `DataSource` describes "how to
//     fetch given params"; the `FieldSourceBinding` adds "how often".
//   • Per-table engine: started when the table editor mounts, stopped on
//     unmount, so hidden tables don't burn requests.
//   • Dedup by (sourceId, params): 100 rows sharing one ticker make one request.
//   • Mock sources for the demo: deterministic jitter around a seed price, so
//     the portfolio table visibly "ticks" without a real API.
import type { CellValue, DataSource, FieldConfig, Table } from "../types";
import { getParamValue, useDataStore, type SourceStatus } from "../store";

/** Resolve the fetch result for a single (source, params) pair. `mock` sources
 *  produce deterministic jitter; `http` would call the URL (Phase 2 — left as
 *  a clear seam). Returns the raw selected value or null on miss. */
async function fetchValue(
  source: DataSource,
  params: Record<string, string>,
): Promise<CellValue | null> {
  if (source.type === "mock") {
    return mockFetch(source, params);
  }
  // http: Phase 2 seam. The selector path is applied to the JSON response.
  // Intentionally not implemented in Phase 1 — the demo uses mock sources.
  void source.url;
  return null;
}

/** Mock provider map: keyed by `url` (treated as a provider name). Each entry
 *  returns a number for the given params. The stock provider produces a price
 *  that jitters around a per-name base each tick, so the portfolio visibly
 *  updates. The base is keyed by the same value the binding feeds as `ticker`
 *  (here: the holding's 名称). Extend with new names as needed. */
const MOCK_BASE_PRICES: Record<string, number> = {
  "半导体设备ETF国泰": 1.794,
  "通信ETF国泰": 1.576,
};

/** Deterministic pseudo-random in [0,1) from a string seed + tick counter. */
function seededRand(seedStr: string, tick: number): number {
  let h = 2166136261;
  const s = `${seedStr}|${tick}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

/** Mock stock-quote fetch: jitters ±3% around a per-ticker base price. The
 *  `mockSeed` on the source advances each call so the value changes visibly. */
function mockFetch(
  source: DataSource,
  params: Record<string, string>,
): CellValue | null {
  const ticker = params.ticker ?? params.code ?? params.q ?? "";
  if (!ticker) return null;
  if (source.url === "stock-quote") {
    const base = MOCK_BASE_PRICES[ticker] ?? 100;
    const tick = source.mockSeed ?? 0;
    const jitter = (seededRand(ticker, tick) - 0.5) * 0.06; // ±3%
    return Math.round(base * (1 + jitter) * 100) / 100;
  }
  return null;
}

/** One tick of the source engine: collect every (source, params) pair the
 *  table needs, fetch each once, and write results back to all matching cells.
 *  Exposed so tests can drive a single tick deterministically. */
export async function runSourceTick(table: Table, tickSeed: number): Promise<void> {
  const sourceFields = table.fields.filter((f): f is FieldConfig & { source: NonNullable<FieldConfig["source"]> } => f.type === "source" && Boolean(f.source));
  if (sourceFields.length === 0) return;
  const sourcesById = new Map((table.dataSources ?? []).map((s) => [s.id, s]));

  // Collect unique (sourceId, paramKey) → { source, params, targets: [recordId/fieldId] }
  type Target = { recordId: string; fieldId: string };
  const jobs = new Map<string, { source: DataSource; params: Record<string, string>; targets: Target[] }>();

  for (const field of sourceFields) {
    const source = sourcesById.get(field.source.sourceId);
    if (!source) continue;
    for (const rec of table.records) {
      const params: Record<string, string> = {};
      let hasAll = true;
      for (const [key, ps] of Object.entries(field.source.params)) {
        const v = getParamValue(rec, ps);
        if (v === null) {
          hasAll = false;
          break;
        }
        params[key] = v;
      }
      if (!hasAll) continue;
      const jobKey = `${source.id}|${JSON.stringify(params)}`;
      const existing = jobs.get(jobKey);
      const target: Target = { recordId: rec.id, fieldId: field.id };
      if (existing) {
        existing.targets.push(target);
      } else {
        jobs.set(jobKey, { source: { ...source, mockSeed: tickSeed }, params, targets: [target] });
      }
    }
  }

  const setSourceValue = useDataStore.getState().setSourceValue;
  const tableId = table.id;

  // Mark all targets loading, then fetch.
  for (const job of jobs.values()) {
    for (const tgt of job.targets) {
      setSourceValue(tableId, tgt.recordId, tgt.fieldId, getExisting(table, tgt.recordId, tgt.fieldId), { state: "loading" });
    }
  }

  await Promise.all(
    Array.from(jobs.values()).map(async (job) => {
      try {
        const value = await fetchValue(job.source, job.params);
        const status: SourceStatus = { state: "ok", fetchedAt: Date.now() };
        for (const tgt of job.targets) {
          setSourceValue(tableId, tgt.recordId, tgt.fieldId, value, status);
        }
      } catch (e) {
        const status: SourceStatus = { state: "error", error: e instanceof Error ? e.message : String(e), fetchedAt: Date.now() };
        for (const tgt of job.targets) {
          setSourceValue(tableId, tgt.recordId, tgt.fieldId, getExisting(table, tgt.recordId, tgt.fieldId), status);
        }
      }
    }),
  );
}

function getExisting(table: Table, recordId: string, fieldId: string): CellValue {
  return table.records.find((r) => r.id === recordId)?.cells[fieldId] ?? null;
}
