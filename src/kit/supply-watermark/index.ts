import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { ChecklistItem } from '../../release-loop/checklist.js';
import { renderGoalContractSection } from '../../self-implement/goal-contract-fields.js';

export interface WatermarkPolicy {
  queue_below: number;
  active_batches_at_most: number;
  batch_cells: number;
  observation_max_age_min: number;
  exhaustion_to: string;
}

export function loadWatermarkPolicy(): WatermarkPolicy {
  const p = parse(readFileSync(new URL('../../../graphs/policies/supply-low-watermark.yaml', import.meta.url), 'utf8')) as WatermarkPolicy;
  if (!p || ![p.queue_below, p.active_batches_at_most, p.batch_cells, p.observation_max_age_min].every(x => Number.isSafeInteger(x) && x >= 0)
      || !p.batch_cells || !p.observation_max_age_min || !p.exhaustion_to) throw new Error('invalid supply-low-watermark policy');
  return p;
}

export interface SupplyObservation {
  queue: number;
  pregate: number | null;
  batches: number | null;
  hands: number | null;
}

export function supplyPaths(cell: ChecklistItem): string[] {
  const pathPattern = /(?:src|graphs|test|plugins|scripts|bin)\/[A-Za-z0-9_./-]+/gu;
  const legacy = [cell.title, cell.body, ...(cell.refs ?? [])].join(' ').match(pathPattern) ?? [];
  const declared = cell.dataPointer?.paths?.length ? cell.dataPointer.paths : legacy;
  const normalized = declared.map(path => path.replace(/[./]+$/u, ''));
  return [...new Set(normalized)].filter(path =>
    /^(?:src|graphs|test|plugins|scripts|bin)\/[A-Za-z0-9_./-]+$/u.test(path) && !path.split('/').includes('..')).sort();
}

const overlaps = (a: string, b: string): boolean => a === b || a.startsWith(b + '/') || b.startsWith(a + '/');

export function selectGoals(cells: readonly ChecklistItem[], version: string, hot: readonly string[], excluded: (id: string) => boolean, cap: number) {
  const closed = new Set(cells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id));
  const busy = hot.map(path => path.replace(/\/+$/u, '').toLowerCase());
  const candidates = cells.filter(c => c.status === 'yellow' && !c.evidence?.trim() && !c.writer && !c.reserve && !c.disposition
    && c.kind !== 'postpub' && (!c.dispatchKind || c.dispatchKind === 'code')
    && (c.priority === 'P0' || c.priority === 'P1') && /^[A-Z0-9][A-Z0-9-]*$/u.test(c.id)
    && c.doneCriterion?.trim() && (c.predecessors ?? []).every(id => closed.has(id)))
    .sort((a, b) => a.priority!.localeCompare(b.priority!) || a.id.localeCompare(b.id));
  const goals = [];
  for (const c of candidates) {
    if (goals.length === cap) break;
    const files = supplyPaths(c);
    if (!files.length || excluded(c.id) || files.some(path => busy.some(b => overlaps(b, path.toLowerCase())))) continue;
    const claim = c.doneCriterion!.trim().replace(/\s+/gu, ' ');
    const contract = {
      contract: 'goal-contract@1',
      core: [{ id: 'C1', claim, security4: 'none', proof: { kind: 'sim', ref: `ops/${c.id}-CORE`, status: 'new' } }],
      edges: [{ id: 'E1', case: '완료 조건을 충족하지 못한 입력', expect: 'fixed',
        proof: { kind: 'sim', ref: `ops/${c.id}-EDGE`, status: 'new' } }],
      proof_budget: { scenes_max: 8, seeds: 5 },
    };
    const goal = [
      `${version} ${c.priority} · ${c.owner ?? 'BRD'} · ${c.id}`, c.title, c.body,
      `Done-when: ${claim}`, `대상 경로: ${files.join(' · ')}`,
      `SimKit에서 ${c.id}-CORE와 ${c.id}-EDGE를 실제 제품 진입점으로 검증한다. PR 제목 끝에 (${c.id}), 본문에 «칸: ${c.id}»를 남긴다.`,
      '집중 테스트와 pregate-light 결과를 남긴다.',
      renderGoalContractSection(claim), '## CONTRACT', '\x60\x60\x60yaml', JSON.stringify(contract, null, 2), '\x60\x60\x60',
    ].filter(Boolean).join('\n');
    goals.push({ id: c.id, cell: c.id, cellId: c.id, goal, files, completion: 'code-pr', deliverable: 'code', priority: c.priority, owner: c.owner, contract });
    busy.push(...files.map(path => path.toLowerCase()));
  }
  return goals;
}

export type SupplyGoal = ReturnType<typeof selectGoals>[number];
export interface SupplyPorts {
  goals: () => SupplyGoal[];
  place: (goals: readonly SupplyGoal[], reason: string) => { host: string | null; detail: string };
  exhaust: () => void;
}

export function supplyTick(observation: SupplyObservation, policy: WatermarkPolicy, ports: SupplyPorts) {
  const { queue, batches } = observation;
  const reason = queue < policy.queue_below ? `queue ${queue} < ${policy.queue_below}`
    : batches !== null && batches <= policy.active_batches_at_most ? `active batches ${batches} ≤ ${policy.active_batches_at_most}` : null;
  if (!reason) return { status: batches === null ? 'unknown' : 'above-watermark', count: 0, host: null, reason: 'watermark not crossed', observation };
  const goals = ports.goals();
  if (!goals.length) {
    ports.exhaust();
    return { status: 'exhausted', count: 0, host: null, reason, observation };
  }
  const placed = ports.place(goals, reason);
  return { status: placed.host ? 'fired' : 'deferred', count: placed.host ? goals.length : 0,
    host: placed.host, reason: `${reason} · ${placed.detail}`, observation };
}
