// BRD-BRAIN. The conductor owns admission and the queue. Join its coordinates to
// actual board rows before offering a contract or a pull to the decision grade.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendJsonl, missingOrgansPath, readMissingOrgans } from '../../kit/elan-resident/contract.js';
import { SECURITY4, type Security4 } from '../../kit/contract-intake/draft.js';
import type { RightsTurnDeps, RightsTurnPull } from './rights-turn-kind.js';

export interface Supply {
  at: string;
  current: string;
  pickable: number;
  idle: number;
  ratio: number;
  queue: string[];
  boards: Record<string, { id: string; priority: string | null }[]>;
}

export function supplySnapshot(root: string, deps: RightsTurnDeps, pull: RightsTurnPull, now: Date, staleMin: number): Supply | null {
  const b = deps.boards?.();
  if (!b || !deps.readyOn) return null;
  try {
    const file = join(root, 'loop-agents', 'fleet-conductor', 'candidates.json');
    const data = JSON.parse(readFileSync(file, 'utf8'));
    const age = now.getTime() - Date.parse(data.at);
    const pickable = data.eligible?.[b.current], idle = data.capacity?.freeHosts;
    if (!(age >= 0 && age <= staleMin * 60_000) || !Number.isSafeInteger(pickable) || pickable < 0
      || !Number.isSafeInteger(idle) || idle < 0 || !Array.isArray(data['needs-contract'])) return null;
    const boards: Supply['boards'] = {};
    for (const version of [b.current, b.next, ...(b.later ?? [])].slice(0, 1 + (pull.boards ?? 1))) {
      if (version) boards[version] = deps.readyOn(version).filter(row => pull.priorities.includes(row.priority ?? ''));
    }
    const queue = data['needs-contract'].filter((x: unknown): x is string => typeof x === 'string' && Object.hasOwn(boards, x.split('@')[1] ?? ''));
    return { at: data.at, current: b.current, pickable, idle, ratio: idle ? pickable / idle : 1, queue, boards };
  } catch { return null; }
}

type Command = Record<string, unknown>;
export function offered(s: Supply, c: Command): boolean {
  if (c.cmd === 'contract-intake') return s.queue.includes(`${c.cell}@${c.version}`)
    && SECURITY4.includes(c.security4 as Security4);
  if (c.cmd === 'cell-move') return c.to === s.current && c.from !== s.current && typeof c.from === 'string'
    && Object.hasOwn(s.boards, c.from) && s.boards[c.from]!.some(row => row.id === c.cell);
  return true;
}

// Explanatory prose can change between retries. Only the executed rows and
// their coordinates identify a prescription.
export const prescription = (commands: Command[]) => JSON.stringify(commands.map(c =>
  [c.cmd, c.cell ?? c.id, c.version, c.security4, c.from, c.to, c.priority, c.owner]).sort());

export interface Effect { key: string; before: number; at: string; misses: number; after?: number }
export function judgeEffect(root: string, agent: string, effect: Effect, s: Supply, now: Date): void {
  if (effect.after !== undefined || Date.parse(s.at) <= Date.parse(effect.at)) return;
  effect.after = s.ratio;
  effect.misses = s.idle && s.ratio <= effect.before ? effect.misses + 1 : 0;
  if (effect.misses !== 2) return;
  const organ = `supply:${effect.key}`;
  if (readMissingOrgans(root).some(r => r.agent === agent && r.organ === organ && r.source === 'outcome')) return;
  appendJsonl(missingOrgansPath(root), { at: now.toISOString(), agent, kpi: 'pickable_per_idle', organ,
    why: `Two no-effect turns, pickable/idle ${effect.before} → ${s.ratio}`, source: 'outcome' });
}
