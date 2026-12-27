// CHAOS-ARMY-HARNESS — the ONE shared executor (node kind kit:chaos-drill · CLI `eln chaos`). Every monkey and every replayed
// incident runs through runDrill: guard (universe ⊕ live window) → inject (door) → tick the real healer on the simulated clock →
// first detection ⊕ first heal → auto-rollback → verdict (PASS / literal red reason) → MTTR → reinject in the same universe
// (MTTR change ⊕ memory update) → drill ledger rows (inject · detect · heal · rollback · verdict, each with who and class).
// 세 얼굴: 관측 = drill ledger <state>/chaos/drills.jsonl · 판단 근거 = catalogue expect ⊕ MTTR budget · 수복과 인계 = rollback ⊕
// the gap list (door none / red reason) for the owner named in expect.heal_by.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { healerClassOf, type ChaosCatalog, type ChaosMonkey, type ChaosUniverse, type HealerClass } from './catalog.js';
import { DOORS } from './doors.js';

export type DrillVerdict = 'PASS' | 'FAIL';
export type RedReason = 'no-healer-door' | 'no-detect' | 'false-detect' | 'detected-not-healed' | 'healed-by-unexpected' | 'over-budget';
export interface DrillPass {
  readonly detectTick: number | null; readonly healTick: number | null; readonly detectedBy: string | null; readonly healedBy: string | null;
  readonly detectTruthful: boolean; readonly falseDetect: boolean; readonly mttrMin: number | null; readonly memoryUpdated: boolean; readonly notes: readonly string[]; readonly detectNote: string | null;
}
export interface DrillResult {
  readonly drill: string; readonly monkey: string; readonly antigen: string | null; readonly incident: string | null; readonly universe: ChaosUniverse; readonly family: string;
  readonly verdict: DrillVerdict; readonly reason: RedReason | null; readonly detectTruthful: boolean; readonly detectedBy: string | null; readonly healedBy: string | null;
  readonly healClass: HealerClass | null; readonly mttrMin: number | null; readonly memoryUpdated: boolean;
  /** second injection in the same universe: its MTTR and the change (negative = faster) · null = no reinjection */
  readonly reinject: { readonly mttrMin: number | null; readonly deltaMin: number | null; readonly memoryUpdated: boolean } | null;
  readonly gap: string | null; readonly detectNote: string | null; readonly lastNote: string;
}
export interface DrillOpts {
  readonly universe: ChaosUniverse;
  /** universe state root (sim = a fresh temp dir · test = the isolated test universe root) */
  readonly root: string;
  readonly now: Date;
  /** Optional persistent training ledger, separate from the disposable simulation state. */
  readonly ledgerRoot?: string;
  /** Weave target, retained on every training timeline row. */
  readonly weaveNode?: string;
  readonly window?: string | null;
  readonly overrides?: Readonly<Record<string, unknown>>;
  readonly incident?: string | null;
  /** append ledger rows (default true) */
  readonly ledger?: boolean;
}

export const drillLedgerPath = (root: string, catalog: ChaosCatalog): string => join(root, catalog.policy.ledger);

/** Live guard: a declared window that covers now and names the monkey ⊕ the monkey allows live ⊕ it is reversible. */
export function liveGuard(catalog: ChaosCatalog, monkey: ChaosMonkey, universe: ChaosUniverse, window: string | null | undefined, now: Date): string | null {
  if (!monkey.universes.includes(universe) && universe !== 'live') return `${monkey.id} is not declared for universe ${universe} (declared: ${monkey.universes.join(', ')})`;
  if (universe !== 'live') return null;
  if (!monkey.live.allowed) return `${monkey.id}: live not allowed`;
  if (!monkey.live.reversible) return `${monkey.id}: injection is not reversible — never live`;
  if (!window) return 'live needs --window <id> (graphs/policies/chaos-monkeys.yaml policy.live.windows)';
  const w = catalog.policy.live.windows.find(x => x.id === window);
  if (!w) return `window ${window} is not declared (declared: ${catalog.policy.live.windows.map(x => x.id).join(', ') || 'none'})`;
  const t = now.getTime();
  if (!(Date.parse(w.start) <= t && t <= Date.parse(w.end))) return `window ${window} is ${w.start} → ${w.end}, not now`;
  if (!w.monkeys.includes(monkey.id)) return `window ${window} does not name ${monkey.id}`;
  return null;
}

/** The drill measures changed memory content, including rewrites that preserve byte length. */
export function memoryFingerprint(files: readonly string[]): string {
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(JSON.stringify(file));
    if (existsSync(file)) hash.update('present:').update(readFileSync(file));
    else hash.update('missing');
  }
  return hash.digest('hex');
}

async function onePass(catalog: ChaosCatalog, monkey: ChaosMonkey, inject: Readonly<Record<string, unknown>>, root: string, t0: Date,
  row: (phase: string, at: Date, extra: Record<string, unknown>) => void): Promise<DrillPass> {
  const { tickMin, maxTicks } = catalog.policy;
  row('inject', t0, { door: monkey.door, inject });
  const door = await DOORS[monkey.door](root, inject, t0);
  const memBefore = memoryFingerprint(door.memoryFiles);
  let detectNote: string | null = null; let detectTick: number | null = null; let healTick: number | null = null; let detectedBy: string | null = null; let healedBy: string | null = null; let detectTruthful = false; let falseDetect = false;
  const notes: string[] = [];
  try {
    for (let t = 1; t <= maxTicks; t++) {
      const now = new Date(t0.getTime() + t * tickMin * 60_000);
      const o = await door.tick(t, now);
      notes.push(`t${t} ${o.note}`);
      if (o.detectTruthful === false) {
        falseDetect = true;
        if (detectTick === null) { detectTick = t; detectedBy = o.detected; detectNote = o.note; row('detect', now, { by: o.detected, truthful: false, note: o.note }); }
        break;
      }
      if (o.detected && detectTick === null) { detectTick = t; detectedBy = o.detected; detectNote = o.note; detectTruthful = true; row('detect', now, { by: o.detected, truthful: true, note: o.note }); }
      if (o.healed) { healTick = t; healedBy = o.healed; if (detectTick === null) { detectTick = t; detectedBy = o.detected ?? o.healed; detectTruthful = true; } row('heal', now, { by: o.healed, class: healerClassOf(catalog.policy, o.healed), note: o.note }); break; }
      if (monkey.door === 'none') break;
    }
  } finally {
    door.rollback();
    row('rollback', new Date(t0.getTime() + (healTick ?? maxTicks) * tickMin * 60_000), { undo: monkey.live.undo ?? 'door rollback' });
  }
  return { detectTick, healTick, detectedBy, healedBy, detectTruthful, falseDetect, mttrMin: healTick === null ? null : healTick * tickMin, memoryUpdated: memoryFingerprint(door.memoryFiles) !== memBefore, notes, detectNote };
}

function judge(monkey: ChaosMonkey, p: DrillPass): RedReason | null {
  if (monkey.door === 'none') return 'no-healer-door';
  if (p.falseDetect) return 'false-detect';
  if (p.detectTick === null) return 'no-detect';
  if (!p.detectTruthful || !monkey.expect.detectBy.includes(p.detectedBy ?? '')) return 'false-detect';
  if (p.healTick === null) return 'detected-not-healed';
  if (!monkey.expect.healBy.includes(p.healedBy ?? '')) return 'healed-by-unexpected';
  if ((p.mttrMin ?? Infinity) > monkey.mttrBudgetMin) return 'over-budget';
  return null;
}

export async function runDrill(catalog: ChaosCatalog, monkeyId: string, o: DrillOpts): Promise<DrillResult> {
  const monkey = catalog.monkeys.find(m => m.id === monkeyId);
  if (!monkey) throw new Error(`unknown monkey ${monkeyId} (known: ${catalog.monkeys.map(m => m.id).join(', ')})`);
  const refused = liveGuard(catalog, monkey, o.universe, o.window, o.now);
  if (refused) throw new Error(`chaos guard: ${refused}`);
  const drill = `${o.incident ?? monkey.id}@${o.now.toISOString()}${o.weaveNode ? ':' + randomUUID() : ''}`;
  const ledger = drillLedgerPath(o.ledgerRoot ?? o.root, catalog);
  const row = (phase: string, at: Date, extra: Record<string, unknown>) => {
    if (o.ledger === false) return;
    mkdirSync(dirname(ledger), { recursive: true });
    appendFileSync(ledger, `${JSON.stringify({ drill, monkey: monkey.id, antigen: monkey.antigen, incident: o.incident ?? null, universe: o.universe, family: monkey.family, ...(o.weaveNode ? { weaveNode: o.weaveNode } : {}), phase, at: at.toISOString(), ...extra })}\n`);
  };
  const inject = { ...monkey.inject, ...(o.overrides ?? {}) };
  const first = await onePass(catalog, monkey, inject, o.root, o.now, row);
  const reason = judge(monkey, first);
  let reinject: DrillResult['reinject'] = null;
  if (catalog.policy.reinject && monkey.door !== 'none') {
    const t1 = new Date(o.now.getTime() + (catalog.policy.maxTicks + 1) * catalog.policy.tickMin * 60_000);
    const second = await onePass(catalog, monkey, inject, o.root, t1, row);
    reinject = { mttrMin: second.mttrMin, deltaMin: second.mttrMin !== null && first.mttrMin !== null ? second.mttrMin - first.mttrMin : null, memoryUpdated: second.memoryUpdated };
  }
  const detectTruthful = !first.falseDetect && first.detectTick !== null && first.detectTruthful && monkey.expect.detectBy.includes(first.detectedBy ?? '');
  const result: DrillResult = {
    drill, monkey: monkey.id, antigen: monkey.antigen, incident: o.incident ?? null, universe: o.universe, family: monkey.family, verdict: reason ? 'FAIL' : 'PASS', reason, detectTruthful,
    detectedBy: first.detectedBy, healedBy: first.healedBy, healClass: healerClassOf(catalog.policy, first.healedBy), mttrMin: first.mttrMin,
    memoryUpdated: first.memoryUpdated, reinject, gap: reason ? monkey.gap ?? `${monkey.id}: ${reason}` : null, detectNote: first.detectNote, lastNote: first.notes[first.notes.length - 1] ?? '',
  };
  row('verdict', o.now, { verdict: result.verdict, reason, detectTruthful, detectedBy: result.detectedBy, healedBy: result.healedBy, healClass: result.healClass,
    mttrMin: result.mttrMin, memoryUpdated: result.memoryUpdated, reinject, gap: result.gap });
  return result;
}

export async function runIncident(catalog: ChaosCatalog, incidentId: string, o: Omit<DrillOpts, 'incident' | 'overrides'>): Promise<DrillResult | { incident: string; verdict: 'FAIL'; reason: 'no-replay-monkey'; needs: string }> {
  const inc = catalog.incidents.find(i => i.id === incidentId);
  if (!inc) throw new Error(`unknown incident ${incidentId}`);
  if (!inc.replay) return { incident: inc.id, verdict: 'FAIL', reason: 'no-replay-monkey', needs: inc.needs ?? '' };
  return runDrill(catalog, inc.replay, { ...o, incident: inc.id, overrides: inc.overrides });
}

// ── daily report: self-heal % ⊕ detect-truthful % ⊕ MTTR per monkey from the drill ledger ──────────────────────────────────
export interface ChaosReportRow { readonly monkey: string; readonly drills: number; readonly pass: number; readonly detectTruthful: number; readonly detectTruthfulPct: number; readonly selfHealPct: number; readonly mttrP50Min: number | null; readonly lastReason: string | null; readonly healers: string }
const isTruthfulRow = (v: Record<string, unknown>): boolean => v.detectTruthful === true || (v.detectTruthful === undefined && v.verdict === 'PASS');
export function chaosReport(rows: ReadonlyArray<Record<string, unknown>>, sinceMs: number): { readonly rows: ChaosReportRow[]; readonly selfHealPct: number; readonly detectTruthfulPct: number; readonly drills: number } {
  const verdicts = rows.filter(r => r.phase === 'verdict' && Date.parse(String(r.at)) >= sinceMs);
  const by = new Map<string, Array<Record<string, unknown>>>();
  for (const v of verdicts) { const k = String(v.monkey); by.set(k, [...(by.get(k) ?? []), v]); }
  const out: ChaosReportRow[] = [...by.entries()].map(([monkey, vs]) => {
    const pass = vs.filter(v => v.verdict === 'PASS').length;
    const truthful = vs.filter(isTruthfulRow).length;
    const self = vs.filter(v => v.verdict === 'PASS' && v.healClass === 'elan').length;
    const m = vs.map(v => v.mttrMin).filter((x): x is number => typeof x === 'number').sort((a, b) => a - b);
    return { monkey, drills: vs.length, pass, detectTruthful: truthful, detectTruthfulPct: Math.round((truthful / vs.length) * 100), selfHealPct: Math.round((self / vs.length) * 100), mttrP50Min: m.length ? m[Math.floor((m.length - 1) / 2)]! : null,
      lastReason: (vs[vs.length - 1]!.reason as string | null) ?? null, healers: [...new Set(vs.map(v => String(v.healedBy ?? '-')))].join(',') };
  }).sort((a, b) => a.monkey.localeCompare(b.monkey));
  const self = verdicts.filter(v => v.verdict === 'PASS' && v.healClass === 'elan').length;
  const truthful = verdicts.filter(isTruthfulRow).length;
  return { rows: out, selfHealPct: verdicts.length ? Math.round((self / verdicts.length) * 100) : 0, detectTruthfulPct: verdicts.length ? Math.round((truthful / verdicts.length) * 100) : 0, drills: verdicts.length };
}

export function readDrillLedger(path: string): Array<Record<string, unknown>> {
  return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l) as Record<string, unknown>) : [];
}
