// Calendar / schedule view of the multi-dimensional table feature. This is the
// "日程提醒 / 预定任务" surface: schedule items (derived from every date-typed
// cell across all tables — see mockData.tableScheduleItems) laid out on a month
// grid. A schedule item's date is its scheduled time — the slot a future cron /
// scheduled-task backend would populate.
//
// Layout: a 7-column × 6-row month grid (weeks start on Monday). Each cell
// shows the day number and any items due that day as compact pills.
//
// Design language: cream-on-cream — cell borders are 1px `hairline`, the body
// sits on `canvas`, non-month days fade to `muted-soft`. The ONLY coral is
// today's day number (a key identifier, the correct scarce use of the brand
// accent) — never a full-cell fill. Weekday headers use caption-uppercase.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight } from "lucide-react";

/** A schedule entry projected onto the month grid. `due` is a `YYYY-MM-DD`
 *  date — the slot a future cron / scheduled-task backend would populate.
 *  Today this is projected from task start/expected-end dates by DataView. */
export interface ScheduleItem {
  id: string;
  due: string;
  title: string;
  source: string;
}

const WEEK_START_DOW = 1; // Monday
const WEEKDAY_LABEL_KEYS = [
  "data.weekdayMon",
  "data.weekdayTue",
  "data.weekdayWed",
  "data.weekdayThu",
  "data.weekdayFri",
  "data.weekdaySat",
  "data.weekdaySun",
];

export function CalendarView({ items }: { items: ScheduleItem[] }) {
  const { t } = useTranslation();
  const today = new Date();
  // The month in view, as { year, month(0-based) }. Defaults to today's month;
  // the nav arrows shift it by whole months.
  const [cursor, setCursor] = useState({ year: today.getFullYear(), month: today.getMonth() });

  // Index items by their YYYY-MM-DD date for O(1) cell lookup.
  const byDay = useMemo(() => {
    const map = new Map<string, ScheduleItem[]>();
    for (const it of items) {
      const list = map.get(it.due);
      if (list) list.push(it);
      else map.set(it.due, [it]);
    }
    return map;
  }, [items]);

  const cells = useMemo(() => buildMonthCells(cursor.year, cursor.month), [cursor]);

  const monthLabel = new Date(cursor.year, cursor.month, 1).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
  });

  const go = (delta: number) =>
    setCursor((c) => {
      const d = new Date(c.year, c.month + delta, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  const goToday = () => setCursor({ year: today.getFullYear(), month: today.getMonth() });

  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(
    today.getDate(),
  ).padStart(2, "0")}`;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Month navigation: prev / label / next + a "Today" text-link. */}
      <div className="flex items-center gap-2 px-4 py-2.5">
        <button
          type="button"
          onClick={() => go(-1)}
          aria-label={t("data.prevMonth")}
          className="rounded-[var(--radius-sm)] p-1 text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
        >
          <ChevronLeft size={16} />
        </button>
        <span className="min-w-[140px] text-center font-display text-[18px] text-[var(--color-ink)]">
          {monthLabel}
        </span>
        <button
          type="button"
          onClick={() => go(1)}
          aria-label={t("data.nextMonth")}
          className="rounded-[var(--radius-sm)] p-1 text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
        >
          <ChevronRight size={16} />
        </button>
        <button
          type="button"
          onClick={goToday}
          className="ml-1 text-[13px] font-medium text-[var(--color-primary)] hover:underline"
        >
          {t("data.today")}
        </button>
      </div>

      {/* Weekday header row — caption-uppercase voice. */}
      <div className="grid grid-cols-7 border-b border-[var(--color-hairline)]">
        {WEEKDAY_LABEL_KEYS.map((key) => (
          <div
            key={key}
            className="px-2 py-1.5 text-center text-[11px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]"
          >
            {t(key)}
          </div>
        ))}
      </div>

      {/* Day grid. Cells size to fill the available height; items scroll inside
          a cell if a day is busy. */}
      <div className="grid min-h-0 flex-1 grid-cols-7 grid-rows-6">
        {cells.map((cell) => {
          const dayItems = byDay.get(cell.key) ?? [];
          const isToday = cell.key === todayKey;
          return (
            <div
              key={cell.key}
              className={`flex min-h-0 flex-col gap-1 border-b border-r border-[var(--color-hairline)] p-1.5 ${
                cell.inMonth ? "bg-[var(--color-canvas)]" : "bg-[var(--color-surface-soft)]"
              }`}
            >
              <div className="flex items-center justify-between">
                <span
                  className={`text-[12px] font-medium ${
                    isToday
                      ? "inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--color-primary)] px-1 text-[var(--color-on-primary)]"
                      : cell.inMonth
                        ? "text-[var(--color-body-strong)]"
                        : "text-[var(--color-muted-soft)]"
                  }`}
                >
                  {cell.day}
                </span>
              </div>
              <div className="flex min-h-0 flex-col gap-1 overflow-y-auto scrollbar-inset">
                {dayItems.map((it) => (
                  <div
                    key={it.id}
                    title={`${it.title} · ${it.source}`}
                    className="flex items-center gap-1.5 truncate rounded-[var(--radius-sm)] bg-[var(--color-surface-card)] px-1.5 py-1 text-[11px] text-[var(--color-body-strong)]"
                  >
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-accent-teal)]" />
                    <span className="truncate">{it.title}</span>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface MonthCell {
  key: string; // YYYY-MM-DD
  day: number;
  inMonth: boolean;
}

/** Build a flat 6×7 = 42-cell array covering the viewed month plus leading and
 *  trailing days from the adjacent months, week-aligned to WEEK_START_DOW. */
function buildMonthCells(year: number, month: number): MonthCell[] {
  const first = new Date(year, month, 1);
  const lead = (first.getDay() - WEEK_START_DOW + 7) % 7;
  const start = new Date(year, month, 1 - lead);
  const cells: MonthCell[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
      d.getDate(),
    ).padStart(2, "0")}`;
    cells.push({ key, day: d.getDate(), inMonth: d.getMonth() === month });
  }
  return cells;
}
