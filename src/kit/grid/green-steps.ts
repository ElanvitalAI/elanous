import { WITHOUT_BRAIN, type Branch, type ChunkOutcome, type Step, type StepMove } from './green-command-types.js';

/** Width limits the book's step without changing the book. Invalid widths stop starts. */
export function widthStep(steps: readonly Step[], width: number, bookStep: number): Step | null {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(bookStep) || bookStep < 1) return null;
  return steps.filter(s => s.step <= bookStep && s.chunks <= width).sort((a, b) => b.step - a.step)[0] ?? null;
}

export interface StepHistory {
  readonly step: number; readonly changedAt: number; readonly outcomes: readonly ChunkOutcome[];
  readonly lowered: readonly string[]; readonly lost: readonly { readonly id: string; readonly at: number; readonly gone: number; readonly total: number }[];
}
export interface StepPolicy { /** cells that must have been lent on this step */ readonly sample: number; /** … and the part of them that came to an end */ readonly share: number; readonly stepMax: number }
const down = (h: StepHistory, p: StepPolicy, why: string) => ({ step: Math.max(1, Math.min(h.step, p.stepMax || 1) - 1), move: 'down' as const, why });
export function nextStep(h: StepHistory, now: number, p: StepPolicy): { step: number; move: StepMove; why: string } {
  if (![h.step, p.sample].every(n => Number.isInteger(n) && n >= 1) || !Number.isInteger(p.stepMax) || p.stepMax < 0 || !(p.share > 0 && p.share <= 1) || !Number.isFinite(now)) return { step: 1, move: 'unmeasured', why: 'the step or its policy cannot be read' };
  const step = Math.max(1, Math.min(h.step, p.stepMax || 1)), once = new Map(h.outcomes.filter(o => o.endedAt <= now).map(o => [o.batch, o])), stay = (move: 'stay' | 'unmeasured', why: string) => ({ step, move, why });
  const bad = [...once.values()].find(o => o.false.length && !h.lowered.includes(o.batch)); if (bad) return down(h, p, `chunk ${bad.batch} called ${bad.false.join(', ')} proven, and another server did not`);
  const loss = h.lost.find(l => l.at <= now && l.total > 0 && l.gone * 2 >= l.total && !h.lowered.includes(l.id)); if (loss) return down(h, p, `${loss.gone} of ${loss.total} servers went away at once (${loss.id})`);
  const since = [...once.values()].filter(o => !o.lists && o.endedAt > h.changedAt), lent = since.reduce((n, o) => n + o.cells.length, 0), finished = since.reduce((n, o) => n + o.finished.length, 0), part = `${finished} of ${lent} cells came to an end`;
  if (since.some(o => o.false.length)) return stay('stay', 'a chunk of this step had a false cell');
  if (lent < p.sample) return stay('unmeasured', `${lent} of the ${p.sample} cells this step needs were lent`);
  if (finished < p.share * lent - 1e-9) return stay('stay', `${part}; ${Math.round(p.share * 100)} % are needed`);
  return step >= p.stepMax ? stay('stay', `${part}; step_max is ${p.stepMax}`) : { step: step + 1, move: 'up', why: `no false cell, and ${part}` };
}
export interface StartFacts {
  readonly stepMax: number | null; readonly valuesError: string | null; readonly ledgerError: string | null;
  readonly hourSpent: number | null; readonly daySpent: number | null; readonly runningCost: number | null; readonly nextCost: number | null;
  readonly hourLimit: number | null; readonly dayLimit: number | null; readonly hqLoad: number | null; readonly maxLoad: number | null;
  readonly brainRoom: boolean; readonly branch: Branch; readonly falseAtFloor: boolean; readonly cause: string | null;
}
export function mayStart(f: StartFacts): string | null {
  if (f.valuesError) return `value unreadable: ${f.valuesError}`;
  if (f.ledgerError) return `ledger unreadable: ${f.ledgerError}`;
  if (f.stepMax === null || !Number.isInteger(f.stepMax) || f.stepMax < 0) return 'value unreadable: step_max';
  if (f.stepMax <= 0) return 'stop switch is on';
  if (f.falseAtFloor && !f.cause?.trim()) return 'false cell needs a cause';
  for (const [name, value] of Object.entries({ hourSpent: f.hourSpent, daySpent: f.daySpent, runningCost: f.runningCost, nextCost: f.nextCost, hourLimit: f.hourLimit, dayLimit: f.dayLimit, hqLoad: f.hqLoad, maxLoad: f.maxLoad }))
    if (value === null || !Number.isFinite(value) || value < 0) return `value unreadable: ${name}`;
  if (f.hourSpent! + f.runningCost! + f.nextCost! > f.hourLimit! || f.hourSpent! + f.runningCost! >= f.hourLimit!) return 'hour money limit';
  if (f.daySpent! + f.runningCost! + f.nextCost! > f.dayLimit! || f.daySpent! + f.runningCost! >= f.dayLimit!) return 'day money limit';
  if (f.hqLoad! >= f.maxLoad!) return 'HQ load limit';
  if (!f.brainRoom && !WITHOUT_BRAIN.includes(f.branch)) return 'no brain has room';
  return null;
}
