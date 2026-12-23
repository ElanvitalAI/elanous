import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { ChecklistItem } from '../../release-loop/checklist.js';
import { renderGoalContractSection } from '../../self-implement/goal-contract-fields.js';
import { prCellIds } from '../cell-busy/index.js';
import { draftRows } from '../goal-contract/copied-rows.js';

export interface WatermarkPolicy {
  queue_below: number;
  green_per_30m_below?: number;
  active_batches_at_most: number;
  lookahead_boards?: number;
  batch_cells: number;
  observation_max_age_min: number;
  exhaustion_to: string;
}

export function loadWatermarkPolicy(): WatermarkPolicy & Required<Pick<WatermarkPolicy, 'green_per_30m_below' | 'lookahead_boards'>> {
  const p = parse(readFileSync(new URL('../../../graphs/policies/supply-low-watermark.yaml', import.meta.url), 'utf8')) as
    WatermarkPolicy & Required<Pick<WatermarkPolicy, 'green_per_30m_below' | 'lookahead_boards'>>;
  if (!p || ![
    p.queue_below, p.green_per_30m_below, p.active_batches_at_most,
    p.lookahead_boards, p.batch_cells, p.observation_max_age_min,
  ].every(x => Number.isSafeInteger(x) && x >= 0)
    || !p.batch_cells || !p.observation_max_age_min || !p.exhaustion_to) {
    throw new Error('invalid supply-low-watermark policy');
  }
  return p;
}

export interface SupplyObservation {
  queue: number;
  pregate: number | null;
  batches: number | null;
  hands: number | null;
  green30m?: number | null;
  emptyLanes?: number | null;
}

export interface BoardSlice {
  readonly version: string;
  readonly items: readonly ChecklistItem[];
}

export interface OpenPrRef {
  readonly number?: number;
  readonly cell?: string | null;
  readonly title?: string | null;
  readonly body?: string | null;
  readonly headRefName?: string | null;
  readonly state?: string | null;
}

const HUMAN_OWNER_RE = /^(?:HAND-.*|.*\/claude|CROWN)$/iu;
const HUMAN_TEXT_RE = /\bRFC\b|설계 결정|needs design|owner decision|사람\s*필요|사람\s*판단|needs[-_\s]human/iu;
const CELL_BODY_REF_RE = /(?:^|\n)\s*칸:\s*`?([A-Z0-9][A-Z0-9-]*)`?/gu;
const CELL_TITLE_REF_RE = /\(([A-Z0-9][A-Z0-9-]*)\)/gu;

export function supplyPaths(cell: ChecklistItem): string[] {
  const pathPattern = /(?:src|graphs|test|plugins|scripts|bin)\/[A-Za-z0-9_./-]+/gu;
  const legacy = [cell.title, cell.body, ...(cell.refs ?? [])].join(' ').match(pathPattern) ?? [];
  const declared = cell.dataPointer?.paths?.length ? cell.dataPointer.paths : legacy;
  const normalized = declared.map(path => path.replace(/[./]+$/u, ''));
  return [...new Set(normalized)].filter(path =>
    /^(?:src|graphs|test|plugins|scripts|bin)\/[A-Za-z0-9_./-]+$/u.test(path) && !path.split('/').includes('..')).sort();
}

const overlaps = (a: string, b: string): boolean => a === b || a.startsWith(b + '/') || b.startsWith(a + '/');

/** Cells needing a human/design decision or dedicated hand/Claude ownership stay out of fleet batch pulls. */
export function isHumanNeededCell(cell: ChecklistItem): boolean {
  if (cell.owner && HUMAN_OWNER_RE.test(cell.owner.trim())) return true;
  const text = [cell.title, cell.body, cell.doneCriterion].filter(Boolean).join('\n');
  return HUMAN_TEXT_RE.test(text);
}

/** Extract cell IDs referenced by open (non-closed/non-merged) PRs so auto-pull skips in-flight PR work. */
export function extractOpenPrCellIds(prs: readonly OpenPrRef[]): Set<string> {
  const ids = new Set<string>();
  for (const pr of prs) {
    if (pr.state === 'CLOSED' || pr.state === 'MERGED') continue;
    for (const m of (pr.body ?? '').matchAll(CELL_BODY_REF_RE)) if (m[1]) ids.add(m[1]);
    for (const m of (pr.title ?? '').matchAll(CELL_TITLE_REF_RE)) if (m[1]) ids.add(m[1]);
    // OPEN-PR-CELL-DETECT-TITLE-PREFIX — the `[seat] CELL-ID — …` head form, every `칸:` id (src/kit/cell-busy · the fleet's reader)
    for (const id of prCellIds(pr)) ids.add(id);
  }
  return ids;
}

function buildSupplyGoal(c: ChecklistItem, version: string, files: readonly string[]) {
  const claim = c.doneCriterion!.trim().replace(/\s+/gu, ' ');
  const contract = {
    contract: 'goal-contract@1',
    core: [{ id: 'C1', claim, security4: 'none', proof: { kind: 'sim', ref: `ops/${c.id}-CORE`, status: 'new' } }],
    edges: [{
      id: 'E1', case: draftRows(claim).edge, expect: 'fixed',
      proof: { kind: 'sim', ref: `ops/${c.id}-EDGE`, status: 'new' },
    }],
    proof_budget: { scenes_max: 8, seeds: 5 },
  };
  const goal = [
    `${version} ${c.priority} · ${c.owner ?? 'BRD'} · ${c.id}`, c.title, c.body,
    `Done-when: ${claim}`, `대상 경로: ${files.join(' · ')}`,
    `SimKit에서 ${c.id}-CORE와 ${c.id}-EDGE를 실제 제품 진입점으로 검증한다. PR 제목 끝에 (${c.id}), 본문에 «칸: ${c.id}»를 남긴다.`,
    '집중 테스트와 pregate-light 결과를 남긴다.',
    renderGoalContractSection(claim), '## CONTRACT', '\x60\x60\x60yaml', JSON.stringify(contract, null, 2), '\x60\x60\x60',
  ].filter(Boolean).join('\n');
  return {
    id: c.id, cell: c.id, cellId: c.id, version, goal, files: [...files],
    completion: 'code-pr', deliverable: 'code', priority: c.priority, owner: c.owner, contract,
  };
}

/**
 * Select eligible P0->P1 goals across ordered release boards (current, next, next-next),
 * excluding landed cells, open-PR cells, human-needed cells, active writer claims, and path conflicts.
 */
export function selectGoalsAcrossBoards(
  boards: readonly BoardSlice[],
  hot: readonly string[],
  excluded: (id: string) => boolean,
  cap: number,
) {
  const closed = new Set(
    boards.flatMap(b => b.items.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id)),
  );
  const busy = hot.map(path => path.replace(/\/+$/u, '').toLowerCase());
  const candidates = boards.flatMap((board, boardIndex) =>
    board.items
      .filter(c => c.status === 'yellow' && !c.evidence?.trim() && !c.writer && !c.reserve && !c.disposition
        && !closed.has(c.id) && !isHumanNeededCell(c)
        && c.kind !== 'postpub' && (!c.dispatchKind || c.dispatchKind === 'code')
        && (c.priority === 'P0' || c.priority === 'P1') && /^[A-Z0-9][A-Z0-9-]*$/u.test(c.id)
        && c.doneCriterion?.trim() && (c.predecessors ?? []).every(id => closed.has(id)))
      .map((cell, itemIndex) => ({ cell, version: board.version, boardIndex, itemIndex })),
  ).sort((a, b) =>
    a.cell.priority!.localeCompare(b.cell.priority!)
    || a.boardIndex - b.boardIndex
    || a.itemIndex - b.itemIndex
    || a.cell.id.localeCompare(b.cell.id));

  const seen = new Set<string>();
  const goals = [];
  for (const { cell: c, version } of candidates) {
    if (goals.length === cap) break;
    if (seen.has(c.id)) continue;
    const files = supplyPaths(c);
    if (!files.length || excluded(c.id) || files.some(path => busy.some(b => overlaps(b, path.toLowerCase())))) continue;
    seen.add(c.id);
    goals.push(buildSupplyGoal(c, version, files));
    busy.push(...files.map(path => path.toLowerCase()));
  }
  return goals;
}

export function selectGoals(cells: readonly ChecklistItem[], version: string, hot: readonly string[], excluded: (id: string) => boolean, cap: number) {
  return selectGoalsAcrossBoards([{ version, items: cells }], hot, excluded, cap);
}

export type SupplyGoal = ReturnType<typeof selectGoalsAcrossBoards>[number];
export interface SupplyPorts {
  goals: () => SupplyGoal[];
  place: (goals: readonly SupplyGoal[], reason: string) => { host: string | null; detail: string };
  exhaust: () => void;
}

export function supplyTick(observation: SupplyObservation, policy: WatermarkPolicy, ports: SupplyPorts) {
  const { queue, batches, green30m, emptyLanes } = observation;
  const hasEmptyLane = emptyLanes !== undefined && emptyLanes !== null
    ? emptyLanes > 0
    : batches !== null && batches <= policy.active_batches_at_most;
  const reason = queue < policy.queue_below ? `queue ${queue} < ${policy.queue_below}`
    : hasEmptyLane && policy.green_per_30m_below !== undefined && green30m !== undefined && green30m !== null && green30m < policy.green_per_30m_below
      ? `green/30m ${green30m} < ${policy.green_per_30m_below}`
      : batches !== null && batches <= policy.active_batches_at_most ? `active batches ${batches} ≤ ${policy.active_batches_at_most}` : null;
  if (!reason) {
    const unmeasured = batches === null && (green30m === undefined || green30m === null);
    return { status: unmeasured ? 'unknown' : 'above-watermark', count: 0, host: null, reason: 'watermark not crossed', observation };
  }
  const goals = ports.goals();
  if (!goals.length) {
    ports.exhaust();
    return { status: 'exhausted', count: 0, host: null, reason, observation };
  }
  const placed = ports.place(goals, reason);
  return {
    status: placed.host ? 'fired' : 'deferred', count: placed.host ? goals.length : 0,
    host: placed.host, reason: `${reason} · ${placed.detail}`, observation,
  };
}
