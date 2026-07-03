// Branch tree panel: a right-side drawer that visualizes ONE conversation's
// branches as a git-like tree.
//
// Rendering uses a lane-based spine model:
//   • a node with ONE child: the child inherits the parent's lane (straight │●)
//   • a fork point (≥2 children): ALL children drop to lane+1 and connect to
//     the parent's lane via an elbow ├──● / └──●; the parent's lane becomes a
//     "spine" that runs down through every non-last child's subtree and the
//     gaps between siblings, terminating at the last child's └ corner.
//   • the trunk runs THROUGH every interior dot ("竖线穿过圆点"), but stops
//     ABOVE a root dot and BELOW a leaf dot — start/end dots are entered
//     from one side only.
//
// Highlighting is per-segment, not per-row: every vertical / horizontal /
// dot decides its own active state from the active path. A spine that
// merely crosses an unrelated subtree stays dim even though it runs through
// rows where the current node is on-path; the elbow + bridge of an active
// fork-child light up only on that one branch.
// Named import (motion + AnimatePresence are both used), not a wildcard; the
// ~30kb LazyMotion trade-off isn't worth the exit-animation behavior change here.
// react-doctor-disable-next-line use-lazy-motion
import { AnimatePresence, motion } from "framer-motion";
import { GitBranch, X } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { api, type BranchNodeDto, type BranchTree } from "../../lib/api";
import { useAppStore } from "../../store/app";

interface TreeNode {
  node: BranchNodeDto;
  children: TreeNode[];
}

/** One enclosing spine lane carried into a descendant's row, with whether
 *  the active path is going to descend further on that spine (i.e. its
 *  not-yet-visited sibling subtree is the active one). */
interface SpineEntry { lane: number; activeBelow: boolean; }

interface LaneNode {
  node: BranchNodeDto;
  children: LaneNode[];
  lane: number;
  /** Lane of this branch's spine = the lane the elbow connects back to.
   *  For trunk/single-child continuation this equals `lane` (no elbow). */
  spineLane: number;
  /** True when this node is the head of a branch off a spine (starts via
   *  ├──● / └──● elbow). */
  isBranchStart: boolean;
  /** True when this node is the last child of its parent's fork. */
  isLastSibling: boolean;
  /** True for fork-children whose enclosing fork's spine is "active going
   *  down" at the elbow row — i.e. THIS child is on the active path. Used
   *  to draw the elbow + bridge + entry stub in the active colour. */
  edgeActive: boolean;
  /** Elbow top stub is active when the active path arrives at this elbow
   *  row via the fork spine — i.e. the active sibling has index ≥ this
   *  child's index. (For the active sibling itself, this equals
   *  `edgeActive`; for siblings ABOVE the active one it's also true; for
   *  siblings BELOW it's false.) */
  topStubActive: boolean;
  /** Elbow bottom stub (├'s lower half) is active when the active path
   *  continues down PAST this row via the fork spine — i.e. the active
   *  sibling has index > this child's index. */
  bottomStubActive: boolean;
  /** Enclosing fork spines that pass through this row (deepest last). */
  enclosing: SpineEntry[];
  /** True when this node has no children (leaf — stop trunk below). */
  isLeaf: boolean;
  /** True when this node is a root (no parent — stop trunk above). */
  isRoot: boolean;
  /** True when an active-path child exists (trunk continues below). */
  hasActiveChild: boolean;
}

// ── Tree building ────────────────────────────────────────────────────────

function buildTree(nodes: BranchNodeDto[]): TreeNode[] {
  const byId = new Map<string, TreeNode>();
  for (const n of nodes) byId.set(n.entryId, { node: n, children: [] });
  const roots: TreeNode[] = [];
  for (const n of nodes) {
    const t = byId.get(n.entryId)!;
    const p = n.parentId ? byId.get(n.parentId) : undefined;
    if (p) p.children.push(t);
    else roots.push(t);
  }
  return roots;
}

function activePath(nodes: BranchNodeDto[], id?: string): Set<string> {
  if (!id) return new Set();
  const byId = new Map(nodes.map((n) => [n.entryId, n] as const));
  const path = new Set<string>();
  let c: string | undefined = id;
  while (c && !path.has(c)) { path.add(c); c = byId.get(c)?.parentId; }
  return path;
}

// ── Lane assignment (git-style spine model) ───────────────────────────────
//
// DFS. A node's lane is:
//   • only child → inherits the parent's lane (straight │●)
//   • fork point (≥2 children): EVERY child drops to a new lane
//     (parent + 1) and connects back via an elbow ├──● / └──●. The
//     parent's lane stays alive as a "spine" running down the LEFT of all
//     the branches' subtrees until it terminates at the last sibling's
//     └ elbow. That spine is what carries "the line that descends past
//     branch 1 to reach branch 2".

function computeLanes(
  roots: TreeNode[],
  pathSet: Set<string>,
): { forest: LaneNode[]; maxLane: number } {
  // `maxLane` is the NUMBER of lane columns (= max lane index + 1), so that
  // `Array.from({ length: maxLane })` renders every lane index.
  let maxLane = 0;

  function assign(
    tree: TreeNode,
    parentLane: number,
    enclosing: SpineEntry[],
    childIndex: number,
    siblingCount: number,
    parentIsRoot: boolean,
    // Whether the elbow into THIS node should be drawn active (= this node
    // is on the active path AND its parent is on the active path).
    edgeActive: boolean,
    topStubActive: boolean,
    bottomStubActive: boolean,
  ): LaneNode {
    const isFork = siblingCount > 1; // THIS node is a fork-child of its parent
    // Git-style: every fork-child drops to a new lane (parent + 1); the
    // parent's lane stays as a spine running down on the left. The first
    // child therefore gets an elbow too — there is NO trunk piercing the
    // first child's dot.
    const lane = isFork ? parentLane + 1 : parentLane;
    maxLane = Math.max(maxLane, lane + 1);
    // The elbow of a fork-child connects back to the parent's lane.
    const spineLane = parentLane;
    const isBranchStart = isFork;
    const isLastSibling = childIndex === siblingCount - 1;
    const isRoot = parentIsRoot;
    const isLeaf = tree.children.length === 0;
    // Whether THIS node IS a fork point (has multiple children — independent
    // of whether the node itself was a fork-child of its parent).
    const isForkPoint = tree.children.length > 1;

    // Identify the active child (if any) among siblings so we know which
    // branch of the fork carries the trunk further down.
    let activeChildIdx = -1;
    for (let i = 0; i < tree.children.length; i++) {
      if (pathSet.has(tree.children[i].node.entryId)) { activeChildIdx = i; break; }
    }
    const hasActiveChild = activeChildIdx >= 0;

    // Enclosing spines carried into each child. When THIS node is a fork
    // point, our own lane becomes the spine that runs down the left of all
    // the branches' subtrees — push it into every non-last child's
    // enclosing stack. The spine is dropped once we enter the LAST
    // sibling (its └ has resolved). activeBelow = the active path will
    // descend on this spine to a sibling AFTER `idx`.
    const childEnclosing = (idx: number): SpineEntry[] => {
      if (!isForkPoint) return enclosing;
      if (idx === tree.children.length - 1) return enclosing;
      const activeBelow = hasActiveChild && activeChildIdx > idx;
      return [...enclosing, { lane: /* our own lane */ lane, activeBelow }];
    };

    const children: LaneNode[] = [];
    for (let i = 0; i < tree.children.length; i++) {
      const childOnPath = pathSet.has(tree.children[i].node.entryId);
      const parentOnPath = pathSet.has(tree.node.entryId);
      // Top stub of the child elbow is active when the active path arrives
      // down our fork spine to that row (active sibling index ≥ i).
      const topStubActive = isForkPoint && parentOnPath && hasActiveChild && activeChildIdx >= i;
      // Bottom stub is active when the spine continues active past that
      // row (active sibling index > i).
      const bottomStubActive = isForkPoint && parentOnPath && hasActiveChild && activeChildIdx > i;
      children.push(
        assign(
          tree.children[i],
          lane,
          childEnclosing(i),
          i,
          tree.children.length,
          false,
          // The elbow into this child is "active" when the active path
          // traverses this edge (parent active AND this child active).
          parentOnPath && childOnPath,
          topStubActive,
          bottomStubActive,
        ),
      );
    }

    return {
      node: tree.node, children, lane, spineLane,
      enclosing, isBranchStart, isLastSibling,
      edgeActive, topStubActive, bottomStubActive,
      isRoot, isLeaf, hasActiveChild,
    };
  }

  const forest = roots.map((r, i) =>
    assign(r, 0, [], i, roots.length, true, pathSet.has(r.node.entryId), false, false),
  );
  return { forest, maxLane };
}

// ── Component ────────────────────────────────────────────────────────────

export function BranchTreePanel() {
  const { t } = useTranslation();
  const {
    branchesOpen: open,
    projectId: pid,
    conversationId: cid,
    conversationTouchedAt,
    setBranchesOpen,
    cancelBranchPreview,
    touchConversation,
  } = useAppStore(
    useShallow((s) => ({
      branchesOpen: s.branchesOpen,
      projectId: s.projectId,
      conversationId: s.conversationId,
      conversationTouchedAt: s.conversationTouchedAt,
      setBranchesOpen: s.setBranchesOpen,
      cancelBranchPreview: s.cancelBranchPreview,
      touchConversation: s.touchConversation,
    })),
  );
  const [tree, setTree] = useState<BranchTree | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => { // react-doctor-disable-line no-cascading-set-state
    if (!open || !pid || !cid) return;
    let cancelled = false;
    setLoading(true);
    api.branches(pid, cid)
      .then((d) => { if (!cancelled) setTree(d); })
      .catch((e) => console.warn("load branch tree failed", e))
      // setTree/setLoading here fire asynchronously in .then/.finally, not
      // synchronously in the effect body — not a cascading-setState pattern.
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, pid, cid, conversationTouchedAt]);

  const nodes = tree?.nodes ?? [];
  // Deps are intentionally the derived values consumed (nodes, activeLeafId),
  // not the whole `tree` object — precise inputs, correct memoization.
  // react-doctor-disable-next-line exhaustive-deps
  const rawForest = useMemo(() => buildTree(nodes), [nodes]);
  // react-doctor-disable-next-line exhaustive-deps
  const pathSet = useMemo(() => activePath(nodes, tree?.activeLeafId), [nodes, tree?.activeLeafId]);
  const { forest, maxLane } = useMemo(() => computeLanes(rawForest, pathSet), [rawForest, pathSet]);
  const labels = tree?.branchLabels ?? {};
  const close = () => setBranchesOpen(false);
  const pick = (eid: string) => {
    if (!pid || !cid || eid === tree?.activeLeafId) return;
    api.setLeaf(pid, cid, { leafId: eid })
      .then(() => { cancelBranchPreview(); touchConversation(); })
      .catch((e) => console.warn("switch branch failed", e));
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.aside
          initial={{ x: 40, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 40, opacity: 0 }}
          transition={{ type: "spring", stiffness: 380, damping: 34 }}
          className="absolute right-0 top-0 z-30 flex h-full w-72 flex-col border-l border-[var(--color-hairline)] bg-[var(--color-surface-soft)] shadow-[var(--shadow-lg)]"
        >
          <header className="flex items-center justify-between border-b border-[var(--color-hairline)] px-3 py-2">
            <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--color-ink)]">
              <GitBranch size={14} className="text-[var(--color-primary)]" />
              {t("branches.title")}
            </div>
            <button type="button" onClick={close} aria-label={t("branches.close")}
              className="rounded-[var(--radius-sm)] p-1 text-[var(--color-muted-soft)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]">
              <X size={14} />
            </button>
          </header>
          <div className="flex-1 overflow-y-auto px-2 py-2">
            {loading && <p className="px-2 py-1 text-[12px] text-[var(--color-muted-soft)]">…</p>}
            {!loading && forest.length === 0 && (
              <p className="px-2 py-1 text-[12px] leading-relaxed text-[var(--color-muted-soft)]">{t("branches.empty")}</p>
            )}
            {!loading && forest.map((r) => (
              <BranchSubtree key={r.node.entryId} tn={r} ml={maxLane}
                al={tree?.activeLeafId ?? null} ps={pathSet} lb={labels} pick={pick} t={t} />
            ))}
          </div>
          <footer className="border-t border-[var(--color-hairline)] px-3 py-2 text-[11px] leading-relaxed text-[var(--color-muted-soft)]">
            {t("branches.hint")}
          </footer>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

// ── Rail row ─────────────────────────────────────────────────────────────
//
function Row({
  style, onClick, children,
}: {
  style: "button" | "spacer";
  onClick?: () => void;
  children: React.ReactNode;
}) {
  const base = "flex w-full items-stretch gap-1 text-left font-mono text-[12px]";
  const cls = style === "button"
    ? `${base} rounded-[var(--radius-sm)] py-1`
    : `${base} py-[1px]`;
  return style === "button"
    ? <button type="button" onClick={onClick} className={cls}>{children}</button>
    : <div className={cls}>{children}</div>;
}

function BranchSubtree({
  tn, ml, al, ps, lb, pick, t,
}: {
  tn: LaneNode;
  ml: number;
  al: string | null;
  ps: Set<string>;
  lb: Record<string, string | undefined>;
  pick: (eid: string) => void;
  t: (key: string) => string;
}) {
  const {
    node, children, lane, spineLane, isBranchStart, isLastSibling,
    enclosing, edgeActive, topStubActive, bottomStubActive,
    isRoot, isLeaf, hasActiveChild,
  } = tn;
  const isActive = node.entryId === al;
  const onPath = ps.has(node.entryId);
  const label = node.preview ?? lb[node.entryId] ??
    (node.parentId == null ? t("branches.main") : node.entryId.slice(0, 8));

  // ── Per-segment colour helper ─────────────────────────────────────────
  // We never apply a row-wide `dim` class — every segment decides its own
  // active state, so unrelated spines passing through this row stay dim
  // even when this node is on-path.
  const tealOn = "border-[var(--color-accent-teal)]";
  const tealOff = "border-[var(--color-accent-teal)] opacity-40";
  const v = (on: boolean) => `absolute left-1/2 -translate-x-1/2 border-l ${on ? tealOn : tealOff}`;
  const hFull = (on: boolean) => `absolute left-0 right-0 top-1/2 -translate-y-1/2 border-t ${on ? tealOn : tealOff}`;
  const hRight = (on: boolean) => `absolute left-1/2 right-0 top-1/2 -translate-y-1/2 border-t ${on ? tealOn : tealOff}`;
  const hLeft = (on: boolean) => `absolute left-0 top-1/2 w-1/2 -translate-y-1/2 border-t ${on ? tealOn : tealOff}`;

  // Trunk colour state at THIS lane:
  //   • the segment ABOVE the dot exists ONLY for trunk continuation
  //     (only-child of an only-child parent). Root has none; fork-children
  //     enter horizontally through the elbow so they also have no
  //     above-segment.
  //   • the segment BELOW the dot is active when the active path continues
  //     into one of our children.
  const hasOwnAbove = !isRoot && !isBranchStart;
  const ownAboveActive = hasOwnAbove && onPath && ps.has(node.parentId ?? "");
  const ownBelowActive = !isLeaf && hasActiveChild;

  /** Render one lane column at index `li` for this node's row. */
  function col(li: number) {
    const isDot = li === lane;
    const encEntry = enclosing.find((e) => e.lane === li);
    const isOwnLane = li === lane;
    const isElbowCol = isBranchStart && li === spineLane;          // ──● elbow anchor
    const isMidHoriz = isBranchStart && li > spineLane && li < lane; // ─ bridge lanes
    const isDotHoriz = isBranchStart && li === lane;               // ─ into the dot
    // Enclosing spine renders as a full-height │ on rows where it just
    // passes through. Skipped on the own-lane column (own-lane has its
    // own above/below segments) and on the elbow column of this row
    // (the elbow's top/bottom stubs replace the spine here so the colour
    // can change across the elbow centre).
    const isEnclosingSpine = !!encEntry && !isOwnLane && !isElbowCol;

    return (
      <span key={li} className="relative w-3 shrink-0">
        {/* ── Enclosing fork spine passing through this row ──
            Active iff this enclosing spine is the one the active path will
            descend on later (activeBelow). */}
        {isEnclosingSpine && (
          <span className={v(!!encEntry && encEntry.activeBelow)} style={{ top: -4, bottom: -4 }} />
        )}
        {/* ── Own-lane trunk: split into above-dot and below-dot halves so
              they can colour independently. Root drops the top half; leaf
              drops the bottom half — so start/end dots are not pierced. ── */}
        {isOwnLane && hasOwnAbove && (
          <span className={v(ownAboveActive)} style={{ top: -4, bottom: "50%" }} />
        )}
        {isOwnLane && !isLeaf && (
          <span className={v(ownBelowActive)} style={{ top: "50%", bottom: -4 }} />
        )}
        {/* ── Elbow vertical TOP stub: connects the fork spine coming down
              from the previous spacer (or the parent dot, if this is the
              first child) into the elbow's centre. Always drawn on a
              fork-child row. Active iff the active path arrives via this
              spine to this row (active sibling index ≥ this one). */}
        {isElbowCol && (
          <span className={v(topStubActive)} style={{ top: -4, bottom: "50%" }} />
        )}
        {/* ── Elbow vertical BOTTOM stub: continues the fork spine down to
              the next sibling. Dropped for the last sibling (└ corner).
              Active iff the active path descends through a later sibling. */}
        {isElbowCol && !isLastSibling && (
          <span className={v(bottomStubActive)} style={{ top: "50%", bottom: -4 }} />
        )}
        {/* ── Elbow horizontal: right half of the corner (center → right edge) ── */}
        {isElbowCol && (
          <span className={hRight(edgeActive)} />
        )}
        {/* ── Bridge horizontals: full-width ─ across intermediate lanes ── */}
        {isMidHoriz && (
          <span className={hFull(edgeActive)} />
        )}
        {/* ── Dot-column horizontal: left edge → center (completes ──●) ── */}
        {isDotHoriz && (
          <span className={hLeft(edgeActive)} />
        )}
        {/* ── Dot ── */}
        {isDot && (
          <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-10">
            <span className={`block h-1 w-1 rounded-full ${
              isActive ? "bg-[var(--color-primary)]" :
              onPath ? "bg-[var(--color-accent-teal)]" :
              "bg-[var(--color-accent-teal)] opacity-40"
            }`} />
          </span>
        )}
      </span>
    );
  }

  const rail = (
    <span className="flex shrink-0">
      {Array.from({ length: ml }, (_, li) => col(li))}
    </span>
  );

  return (
    <div>
      <Row style="button" onClick={() => pick(node.entryId)}>
          {rail}
          <span className="truncate">{label}</span>
          {isActive && <span className="ml-auto shrink-0 pr-1.5 text-[10px] text-[var(--color-muted-soft)]">{t("branches.active")}</span>}
          {!isActive && node.isBranchPoint && (
            <span className="ml-auto shrink-0 pr-1.5 text-[10px] text-[var(--color-muted-soft)]">{children.length}</span>
          )}
      </Row>
      {children.length > 0 && (
        <div>
          {children.map((child, i) => (
            <Fragment key={child.node.entryId}>
              {/* Spacer between siblings: draws the continuing spines.
                  The enclosing spines of THIS subtree pass through (with
                  their inherited activeBelow), PLUS this fork's own spine
                  lane — which is alive in the gap above every non-first
                  child and is active iff the active path descends into a
                  LATER sibling (index > i means: still ahead of us). */}
              {i > 0 && (() => {
                const forkSpineActive = children.some((c, k) => k >= i && ps.has(c.node.entryId)) && onPath;
                return (
                  <Row style="spacer">
                    <span className="flex shrink-0">
                      {Array.from({ length: ml }, (_, li) => {
                        const enc = enclosing.find((e) => e.lane === li);
                        const isForkSpine = li === lane; // parent's own lane = fork spine in the gap
                        if (enc) {
                          return (
                            <span key={li} className="relative w-3 shrink-0">
                              <span className={v(enc.activeBelow)} style={{ top: -4, bottom: -4 }} />
                            </span>
                          );
                        }
                        if (isForkSpine) {
                          return (
                            <span key={li} className="relative w-3 shrink-0">
                              <span className={v(forkSpineActive)} style={{ top: -4, bottom: -4 }} />
                            </span>
                          );
                        }
                        return <span key={li} className="relative w-3 shrink-0" />;
                      })}
                    </span>
                    <span className="truncate" />
                  </Row>
                );
              })()}
              <BranchSubtree tn={child} ml={ml} al={al} ps={ps} lb={lb} pick={pick} t={t} />
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
