// Rule engine — evaluates table-level event/condition/action rules.
//
// Phase 1 supports the `field-change` trigger: when a cell's value changes,
// every enabled rule watching that field fires if its inline `condition`
// (evaluated via Hyperformula against the triggering record) is true. Actions
// run via the store seam (`runRuleActions`).
//
// This module is pure: it takes the table + the change description and returns
// the list of (rule, record) pairs that should fire. The caller (the React
// hook) performs the side effects. This keeps it testable and free of store
// coupling.
import type { DataRecord, Rule, Table } from "../types";
import { evaluatePredicate } from "../formula/engine";

/** A rule that should fire for a record, with its resolved condition result. */
export interface RuleFiring {
  rule: Rule;
  record: DataRecord;
}

/** Compute which rules fire for a change to `fieldId` on `recordId`. Pure: no
 *  store writes. Returns the firings in definition order. */
export function computeFieldChangeFirings(
  table: Table,
  fieldId: string,
  recordId: string,
): RuleFiring[] {
  const rules = table.rules ?? [];
  if (rules.length === 0) return [];
  const record = table.records.find((r) => r.id === recordId);
  if (!record) return [];

  const firings: RuleFiring[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.trigger.type !== "field-change") continue;
    if (rule.trigger.fieldId !== fieldId) continue;
    // Evaluate the inline condition (DSL) against the record. `null` = error
    // or unparseable → treat as not firing (fail safe).
    const ok = rule.condition ? evaluatePredicate(table, record, rule.condition) : true;
    if (ok) firings.push({ rule, record });
  }
  return firings;
}
