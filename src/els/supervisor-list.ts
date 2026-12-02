// LOOP-LIST-BY-SUPERVISOR (0.4.2 P1): SUP loop list grouped by accountable top supervisor (supervises / KPI-OWNERS).
// First screen shows only top supervisors (collapsed, with KPI & aggregated status) — never 33 flat trigger rows.
// Any unowned live loop appears at the very top in red («주인 없음»); read failure and empty list are distinct states.
import { clipCells } from './attach-view.js';
import { loopTone, type LoopAgent, type LoopTone } from './loop-agents.js';
import { ownerLabels, type Accountability, type AgentDecl } from '../kit/supervisor-index/owners.js';

export const UNOWNED_GROUP_KEY = 'unowned';

export interface SupervisorListRow {
  readonly key: string;
  readonly kind: 'unowned' | 'supervisor' | 'child' | 'error';
  readonly label: string;
  readonly tone: LoopTone;
  readonly watch?: string;
  readonly expandable?: boolean;
  readonly parentKey?: string;
  readonly count?: number;
  readonly kpis?: readonly string[];
  readonly statusText?: string;
}

export interface SupervisorTreeSummary {
  readonly supervisors: number;
  readonly totalLoops: number;
  readonly unowned: number;
  readonly errors: number;
  readonly readError: boolean;
  readonly empty: boolean;
}

const RED = '\u001b[31m';
const GREEN = '\u001b[32m';
const DIM = '\u001b[2m';
const OFF = '\u001b[0m';
const TONE_COLOR: Readonly<Record<LoopTone, string>> = { ok: GREEN, idle: DIM, error: RED };

/** Group live loops under their accountable top supervisor using the same ownership verdict as `eln loop owners`. */
export function buildSupervisorTree(
  agents: readonly LoopAgent[],
  declarations: readonly AgentDecl[],
  ownership: Accountability,
  expanded: ReadonlySet<string>,
): { rows: SupervisorListRow[]; summary: SupervisorTreeSummary } {
  const live = agents.filter(a => a.stage !== 'retired');
  if (live.length === 0) {
    return {
      rows: [],
      summary: { supervisors: 0, totalLoops: 0, unowned: 0, errors: 0, readError: false, empty: true },
    };
  }

  const topSet = new Set(ownership.top);
  const detectors = new Map(ownership.detectors.map(d => [d.graph, d]));
  const declById = new Map(declarations.map(d => [d.id, d]));
  const topByTrigger = new Map<string, string>();
  for (const decl of declarations) {
    if (decl.trigger && topSet.has(decl.id)) topByTrigger.set(decl.trigger, decl.id);
  }

  const groups = new Map<string, LoopAgent[]>();
  for (const agent of live) {
    const det = detectors.get(agent.id);
    let owner: string = UNOWNED_GROUP_KEY;
    if (det) {
      owner = det.ok && det.owner && topSet.has(det.owner) ? det.owner : UNOWNED_GROUP_KEY;
    } else {
      const direct = topByTrigger.get(agent.id);
      if (direct) owner = direct;
    }
    groups.set(owner, [...(groups.get(owner) ?? []), agent]);
  }

  const labelOf = ownerLabels(declarations);
  const rows: SupervisorListRow[] = [];
  const unownedChildren = groups.get(UNOWNED_GROUP_KEY) ?? [];
  let totalErrors = 0;

  // Unowned rows ALWAYS appear at the very top in red.
  if (unownedChildren.length > 0) {
    const isOpen = expanded.has(UNOWNED_GROUP_KEY);
    rows.push({
      key: UNOWNED_GROUP_KEY,
      kind: 'unowned',
      tone: 'error',
      expandable: true,
      count: unownedChildren.length,
      statusText: '소유 관계 미확인',
      label: `${isOpen ? '▾' : '▸'} 주인 없음 · ${unownedChildren.length}건 · 소유 관계 미확인`,
    });
    if (isOpen) {
      unownedChildren.forEach((child, idx) => {
        const branch = idx === unownedChildren.length - 1 ? '└' : '├';
        const status = child.lastStatus ?? 'never fired';
        rows.push({
          key: `graph:${child.id}`,
          kind: 'child',
          parentKey: UNOWNED_GROUP_KEY,
          tone: 'error',
          watch: child.id,
          label: `  ${branch} ${child.id} · ${status}${child.outcome ? ` · ${child.outcome.summary}` : ''}`,
        });
      });
    }
  }

  const activeTops = ownership.top.filter(sup => (groups.get(sup)?.length ?? 0) > 0);
  for (const sup of activeTops) {
    const children = groups.get(sup) ?? [];
    const decl = declById.get(sup);
    const kpis = [...new Set([...(decl?.kpis ?? []), ...(decl?.supervises.flatMap(s => s.kpis) ?? [])])];
    const errors = children.filter(c => loopTone(c) === 'error').length;
    totalErrors += errors;
    const tone: LoopTone = errors > 0 ? 'error' : children.some(c => loopTone(c) === 'ok') ? 'ok' : 'idle';
    const statusText = errors > 0 ? `오류 ${errors}` : tone === 'ok' ? '정상' : '대기';
    const isOpen = expanded.has(sup);
    rows.push({
      key: sup,
      kind: 'supervisor',
      tone,
      expandable: true,
      count: children.length,
      kpis,
      statusText,
      label: `${isOpen ? '▾' : '▸'} ${labelOf(sup)} · ${statusText} · ${children.length}건 · KPI ${kpis.length ? kpis.join(', ') : '없음'}`,
    });
    if (isOpen) {
      children.forEach((child, idx) => {
        const branch = idx === children.length - 1 ? '└' : '├';
        const status = child.lastStatus ?? 'never fired';
        rows.push({
          key: `graph:${child.id}`,
          kind: 'child',
          parentKey: sup,
          tone: loopTone(child),
          watch: child.id,
          label: `  ${branch} ${child.id} · ${status}${child.outcome ? ` · ${child.outcome.summary}` : ''}`,
        });
      });
    }
  }

  return {
    rows,
    summary: {
      supervisors: activeTops.length,
      totalLoops: live.length,
      unowned: unownedChildren.length,
      errors: totalErrors,
      readError: false,
      empty: false,
    },
  };
}

/** Back-compat row-only view of buildSupervisorTree. */
export function supervisorListRows(
  agents: readonly LoopAgent[],
  declarations: readonly AgentDecl[],
  ownership: Accountability,
  expanded: ReadonlySet<string>,
): SupervisorListRow[] {
  return buildSupervisorTree(agents, declarations, ownership, expanded).rows;
}

/** A failed refresh must never masquerade as an empty or healthy list. */
export function supervisorListFailure(error: unknown): { rows: SupervisorListRow[]; summary: SupervisorTreeSummary } {
  const msg = error instanceof Error ? error.message : String(error);
  return {
    rows: [{ key: 'read-error', kind: 'error', tone: 'error', label: `목록 읽기 실패 · ${msg}` }],
    summary: { supervisors: 0, totalLoops: 0, unowned: 0, errors: 1, readError: true, empty: false },
  };
}

export function supervisorListLines(
  rows: readonly SupervisorListRow[],
  selected: number,
  width: number,
  colour: boolean,
  summary?: SupervisorTreeSummary,
): string[] {
  const fit = (text: string): string => clipCells(text, Math.max(1, width));
  const paint = (tone: LoopTone, text: string): string => (colour ? `${TONE_COLOR[tone]}${text}${OFF}` : text);

  const readError = summary?.readError ?? rows.some(r => r.kind === 'error');
  const unowned = summary?.unowned ?? rows.find(r => r.kind === 'unowned')?.count ?? 0;
  const supervisors = summary?.supervisors ?? rows.filter(r => r.kind === 'supervisor').length;
  const totalLoops = summary?.totalLoops ?? rows.filter(r => r.kind === 'supervisor' || r.kind === 'unowned').reduce((acc, r) => acc + (r.count ?? 0), 0);
  const errors = summary?.errors ?? rows.filter(r => r.tone === 'error').length;

  const headTone: LoopTone = readError || unowned > 0 || errors > 0
    ? 'error'
    : rows.some(r => r.tone === 'ok') ? 'ok' : 'idle';
  const headText = readError
    ? '✕ SUP · 감독별 루프 · 목록 읽기 실패'
    : `● SUP · 감독별 루프 · 감독 ${supervisors} · 루프 ${totalLoops} · 주인 없음 ${unowned}${errors > 0 ? ` · 오류 ${errors}` : ''}`;

  const out: string[] = [
    paint(headTone, fit(headText)),
    fit('  read-only · ↑↓ 선택 · Enter/→← 접기·펼치기 · 자식 Enter = watch · Ctrl-C 복귀'),
    fit('─'.repeat(Math.max(1, width))),
  ];

  if (rows.length === 0) {
    out.push(fit('  (감독 목록이 비어 있습니다)'));
    return out;
  }

  rows.forEach((row, idx) => {
    const cursor = idx === selected ? '›' : ' ';
    const dot = row.kind === 'error' ? '✕' : '●';
    const text = fit(`${cursor} ${dot} ${row.label}`);
    if (!colour) {
      out.push(text);
      return;
    }
    if (row.kind === 'unowned' || row.kind === 'error') {
      out.push(`${RED}${text}${OFF}`);
      return;
    }
    out.push(text.replace(dot, `${TONE_COLOR[row.tone]}${dot}${OFF}`));
  });
  return out;
}
