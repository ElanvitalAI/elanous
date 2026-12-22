// SUBAGENT-WORKING-UX ④: TUI status bar adapter reading ONLY the canonical Worker Registry projection.
import type { AgentWorkerBridge } from '../../nexus/worker-registry/agent-worker.js';
import type { SubagentStatusColor, SubagentUxProjection } from '../../nexus/worker-registry/subagent-ux.js';

export interface TuiSubagentStatusView {
  readonly wipCount: number;
  readonly runningChildrenCount: number;
  readonly footerLines: readonly string[];
}

function paintSubagentLine(text: string, color: SubagentStatusColor): string {
  if (color === 'red') return `\x1b[31m${text}\x1b[39m`;
  if (color === 'green') return `\x1b[32m${text}\x1b[39m`;
  if (color === 'yellow') return `\x1b[33m${text}\x1b[39m`;
  return `\x1b[2m${text}\x1b[22m`;
}

/** Resolve parent WIP count and colorized TUI status lines from the shared Worker Registry projection. */
export function resolveTuiSubagentStatus(
  projection: SubagentUxProjection | null | undefined,
  parentOrSessionIds: readonly (string | null | undefined)[],
  localActiveChildren: number,
  options?: { readonly painted?: boolean; readonly maxLines?: number },
): TuiSubagentStatusView {
  if (!projection) {
    return { wipCount: localActiveChildren, runningChildrenCount: localActiveChildren, footerLines: [] };
  }
  const match = parentOrSessionIds
    .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    .map((id) => projection.tuiStatusLines(id))
    .find((entry): entry is NonNullable<typeof entry> => entry !== null && entry.lines.length > 0);
  if (!match) {
    return { wipCount: localActiveChildren, runningChildrenCount: localActiveChildren, footerLines: [] };
  }
  const painted = options?.painted !== false;
  const maxLines = options?.maxLines !== undefined ? Math.max(0, Math.floor(options.maxLines)) : undefined;
  const rawChildren = match.lines.map((line) => (
    painted ? paintSubagentLine(`  ↳ ${line.text}`, line.color) : `  ↳ ${line.text}`
  ));
  let footerLines: string[];
  if (maxLines === 0) {
    footerLines = [];
  } else if (maxLines !== undefined && (match.badgeText ? 1 : 0) + rawChildren.length > maxLines) {
    const headerSlots = match.badgeText ? 1 : 0;
    const childSlots = Math.max(0, maxLines - headerSlots);
    if (childSlots === 0) {
      footerLines = match.badgeText ? [`${match.badgeText} (+${rawChildren.length} ${rawChildren.length === 1 ? 'subagent' : 'subagents'})`] : [];
    } else if (childSlots === 1 && rawChildren.length > 1) {
      const more = `  +${rawChildren.length} more subagents`;
      footerLines = [...(match.badgeText ? [match.badgeText] : []), painted ? paintSubagentLine(more, 'dim') : more];
    } else {
      const keepSlots = Math.max(0, childSlots - 1);
      // Prioritize active/non-dim rows (working/failed/blocked) before recent completed rows so long-running subagents stay visible.
      const indexed = rawChildren.map((text, index) => ({
        text,
        index,
        active: match.lines[index]!.color !== 'dim',
      }));
      const activeRows = indexed.filter((item) => item.active);
      const completedRows = indexed.filter((item) => !item.active);
      const keptActive = activeRows.slice(0, keepSlots);
      const remainingSlots = Math.max(0, keepSlots - keptActive.length);
      const keptCompleted = remainingSlots > 0 ? completedRows.slice(-remainingSlots) : [];
      const selected = [
        ...keptActive,
        ...keptCompleted,
      ]
        .sort((a, b) => a.index - b.index)
        .map((item) => item.text);
      const hidden = rawChildren.length - selected.length;
      const moreText = `  +${hidden} more ${hidden === 1 ? 'subagent' : 'subagents'}`;
      footerLines = [
        ...(match.badgeText ? [match.badgeText] : []),
        ...selected,
        ...(hidden > 0 ? [painted ? paintSubagentLine(moreText, 'dim') : moreText] : []),
      ];
    }
  } else {
    footerLines = [...(match.badgeText ? [match.badgeText] : []), ...rawChildren];
  }
  return {
    wipCount: Math.max(localActiveChildren, match.wipCount),
    runningChildrenCount: Math.max(localActiveChildren, match.runningChildrenCount),
    footerLines,
  };
}

const recent = new WeakMap<AgentWorkerBridge, { readonly at: number; readonly projection: SubagentUxProjection }>();

/** The ledger projection, reread when the last one is `maxAgeMs` old. Each read walks every worker row, and a turn asks on every frame (TUI-BUSY-CPU). */
function projectionOf(bridge: AgentWorkerBridge, maxAgeMs: number, now: number): SubagentUxProjection {
  const last = recent.get(bridge);
  if (last && now >= last.at && now - last.at < maxAgeMs) return last.projection;
  const projection = bridge.uxProjection();
  recent.set(bridge, { at: now, projection });
  return projection;
}

/** Read current Worker Registry projection from the active AgentWorkerBridge (if wired). `maxAgeMs` 0 (default) always rereads. */
export function readTuiSubagentStatusFromBridge(
  bridge: AgentWorkerBridge | null | undefined,
  parentOrSessionIds: readonly (string | null | undefined)[],
  localActiveChildren: number,
  options?: { readonly painted?: boolean; readonly maxLines?: number; readonly maxAgeMs?: number },
): TuiSubagentStatusView {
  if (!bridge) return { wipCount: localActiveChildren, runningChildrenCount: localActiveChildren, footerLines: [] };
  return resolveTuiSubagentStatus(projectionOf(bridge, options?.maxAgeMs ?? 0, performance.now()), parentOrSessionIds, localActiveChildren, options);
}
