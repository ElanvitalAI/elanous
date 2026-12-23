/**
 * GUARDIAN-CAPACITY-RUBRIC (0.4.14 P0 · 대표 12-13 16:5x «이걸 왜 수호자가 못 보고 있나 · 루브릭이 없어서인가») — the guardian's four rubric
 * rows for «a land check has no host»: tsc pool memory short (train.jsonl `train.pretsc-host-mem` — a row with a writer and no reader
 * since 12-08) · host refusals handed to GUARDIAN (land ledger) · stranded local capacity (RAM free, routed out on load) · gate-role
 * spot workers below the tsc floor. Numbers: graphs/policies/guardian-capacity-rubric.yaml. A node of the hourly kpi-capacity-autoscale
 * graph (after measure).
 *
 * 세 얼굴: 관측 = train.jsonl · land ledger.jsonl · resource facts · spot fleet.json → {RES}/capacity-rubric/ledger.jsonl (one row a run)
 *          판단 근거 = the rubric table ⊕ land-checks-remote.yaml slots (tsc floor) ⊕ capacity: (busyWhy — the routing rule itself)
 *          수복과 인계 = one prescription row per failing (rule · subject · hour) in GUARDIAN's desired-state ledger (hygiene class
 *          land-host-reroute → homeostasis/land-host-reroute.yaml) ⊕ a spot ask (kpi-capacity spot-ask.json · min_mem_gb = tsc floor)
 *          for the tsc pool rows · guardian-spot-workers keeps every budget guard.
 */
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { busyWhy, loadCapacityPolicy, type CapacityFact, type CapacityPolicy } from '../kit/resource-facts/capacity.js';
import { keptUntil } from '../kit/resource-facts/cap-knobs.js';
import { resRoot } from './burst.js';
import { readSpotAsk, spotAskPath } from './kpi-capacity.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const MIN = 60_000; // not-policy: one minute in ms
export const capacityRubricPolicyPath = (repo = resolve(HERE, '..', '..')): string => join(repo, 'graphs', 'policies', 'guardian-capacity-rubric.yaml');

export type RubricId = 'tsc_pool_memory_short' | 'land_host_refusal_intake' | 'stranded_capacity' | 'spot_tsc_floor';
export interface CapacityRubricPolicy {
  windowMin: number; tailBytes: number;
  rows: {
    tsc_pool_memory_short: { rowsWarn: number; noHostFail: number; spotAsk: number; deadlineMin: number };
    land_host_refusal_intake: { reasons: string[]; failAt: number; spotAsk: number; deadlineMin: number };
    stranded_capacity: { memAvailGbMin: number; deadlineMin: number };
    spot_tsc_floor: { deadlineMin: number };
  };
  prescribe: { hygieneClass: string; ledger: string; spotAskTtlMin: number };
  /** GUARDIAN-CAPACITY-KNOBS-IN-LEDGER: per rule, the capacity knobs GUARDIAN writes on the finding's host (world registry ·
   *  `eln world host set --cap` door · range-checked there) — the lever pulled at once, no PR · absent = card only. */
  knobRx: Partial<Record<RubricId, Readonly<Record<string, number>>>>;
}
type Rec = Record<string, unknown>;
const bad = (m: string): never => { throw new Error(`guardian-capacity-rubric policy: ${m}`); };
const rec = (v: unknown, w: string): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? v as Rec : bad(`${w} must be a mapping`));
const num = (o: Rec, k: string, w: string): number => { const v = o[k]; return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : bad(`${w}.${k} must be a non-negative number`); };
const str = (o: Rec, k: string, w: string): string => { const v = o[k]; return typeof v === 'string' && v ? v : bad(`${w}.${k} must be a non-empty string`); };

/** Strict loader — a missing or malformed field throws naming it (the node fails; it never grades on guessed numbers). */
export function parseCapacityRubricPolicy(text: string): CapacityRubricPolicy {
  const d = rec(parseYaml(text), 'root'); const r = rec(d.rows, 'rows'); const p = rec(d.prescribe, 'prescribe');
  const t = rec(r.tsc_pool_memory_short, 'rows.tsc_pool_memory_short'); const l = rec(r.land_host_refusal_intake, 'rows.land_host_refusal_intake');
  const s = rec(r.stranded_capacity, 'rows.stranded_capacity'); const f = rec(r.spot_tsc_floor, 'rows.spot_tsc_floor');
  const reasons = l.reasons; if (!Array.isArray(reasons) || !reasons.length || !reasons.every(x => typeof x === 'string' && x)) bad('rows.land_host_refusal_intake.reasons must be a non-empty string list');
  return {
    windowMin: num(d, 'window_min', 'root'), tailBytes: num(d, 'tail_bytes', 'root'),
    rows: {
      tsc_pool_memory_short: { rowsWarn: num(t, 'rows_warn', 'rows.tsc_pool_memory_short'), noHostFail: num(t, 'no_host_fail', 'rows.tsc_pool_memory_short'), spotAsk: num(t, 'spot_ask', 'rows.tsc_pool_memory_short'), deadlineMin: num(t, 'deadline_min', 'rows.tsc_pool_memory_short') },
      land_host_refusal_intake: { reasons: reasons as string[], failAt: num(l, 'fail_at', 'rows.land_host_refusal_intake'), spotAsk: num(l, 'spot_ask', 'rows.land_host_refusal_intake'), deadlineMin: num(l, 'deadline_min', 'rows.land_host_refusal_intake') },
      stranded_capacity: { memAvailGbMin: num(s, 'mem_avail_gb_min', 'rows.stranded_capacity'), deadlineMin: num(s, 'deadline_min', 'rows.stranded_capacity') },
      spot_tsc_floor: { deadlineMin: num(f, 'deadline_min', 'rows.spot_tsc_floor') },
    },
    prescribe: { hygieneClass: str(p, 'hygiene_class', 'prescribe'), ledger: str(p, 'ledger', 'prescribe'), spotAskTtlMin: num(p, 'spot_ask_ttl_min', 'prescribe') },
    knobRx: Object.fromEntries(Object.entries(rec(d.knob_rx ?? {}, 'knob_rx')).map(([rule, v]) => {
      if (rule !== 'stranded_capacity' && rule !== 'spot_tsc_floor') bad(`knob_rx.${rule}: only host rules (stranded_capacity · spot_tsc_floor) name a host`);
      const knobs = rec(v, `knob_rx.${rule}`);
      return [rule, Object.fromEntries(Object.keys(knobs).map(k => [k, num(knobs, k, `knob_rx.${rule}`)]))];
    })),
  };
}
export const loadCapacityRubricPolicy = (path = capacityRubricPolicyPath()): CapacityRubricPolicy => parseCapacityRubricPolicy(readFileSync(path, 'utf8'));

// ── pure rubric ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface SpotWorkerRow { host: string; state?: string; roles?: string[]; why?: string }
export interface RubricInput {
  trainLines: string; landLines: string;
  facts: readonly CapacityFact[]; capacity: CapacityPolicy;
  /** the spot fleet's workers · null = fleet.json unreadable → spot row unmeasured (never ok) */
  spots: readonly SpotWorkerRow[] | null;
  /** the tsc floor in GB (land-checks-remote.yaml slots.mem_gb.tsc ⊕ mem_reserve_gb · memFloorGb) · null = unreadable → row unmeasured */
  tscFloorGb: number | null;
  /** GUARDIAN-CAPACITY-KNOBS-IN-LEDGER: one host's own tsc floor (mem_gb.tsc ⊕ its ledger mem_reserve_gb) · absent = tscFloorGb for all
   *  (terra #46009 r1: a spot GUARDIAN gave a lower reserve must not be graded on the global floor). */
  tscFloorFor?: (host: string, gateOnly: boolean) => number;
  /** HOST-KIND-MEM-RESERVE: the floor of a gate-only spot (lower reserve) · absent = tscFloorGb · a spot carrying `hand` keeps tscFloorGb */
  gateSpotTscFloorGb?: number | null;
}
export interface RubricFinding { rule: RubricId; subject: string; state: 'warn' | 'fail'; why: string; spotAsk: number; deadlineMin: number }
export interface RubricReading { rule: RubricId; state: 'ok' | 'warn' | 'fail' | 'unknown'; why: string }

function rowsInWindow(text: string, needle: string, sinceMs: number): Rec[] {
  const out: Rec[] = [];
  for (const line of text.split('\n')) {
    if (!line.includes(needle)) continue;
    try { const r = JSON.parse(line) as Rec; const t = Date.parse(String(r.at ?? '')); if (Number.isFinite(t) && t >= sinceMs) out.push(r); } catch { /* a torn tail line */ }
  }
  return out;
}
/** The RAM the spot-workers onboarding saw (its own ready line «onboarded <os>/<n>c/<ram>G» · spot-workers.ts setState) · null = unknown. */
export const spotRamGiB = (why: string | undefined): number | null => { const m = /onboarded \S+\/\d+c\/(\d+)G\b/.exec(why ?? ''); return m ? Number(m[1]) : null; };

export function capacityRubric(input: RubricInput, pol: CapacityRubricPolicy, now: Date): { readings: RubricReading[]; findings: RubricFinding[] } {
  const since = now.getTime() - pol.windowMin * MIN; const R = pol.rows;
  const readings: RubricReading[] = []; const findings: RubricFinding[] = [];
  // 1 · tsc pool memory short (train.jsonl)
  const mem = rowsInWindow(input.trainLines, '"train.pretsc-host-mem"', since).filter(r => r.event === 'train.pretsc-host-mem');
  const noHost = mem.filter(r => r.reason === 'no host with tsc memory').length;
  const shortHosts = [...new Set(mem.flatMap(r => Array.isArray(r.short) ? (r.short as Rec[]).map(s => `${String(s.host)}@${String(s.availGb)}GB`) : []))].slice(0, 8);
  const t = R.tsc_pool_memory_short;
  const tState = noHost >= t.noHostFail && t.noHostFail > 0 ? 'fail' : mem.length >= t.rowsWarn && t.rowsWarn > 0 ? 'warn' : 'ok';
  const tWhy = `pretsc-host-mem ${mem.length}/${pol.windowMin}분 · no-host ${noHost} · short ${shortHosts.join(',') || '-'}`;
  readings.push({ rule: 'tsc_pool_memory_short', state: tState, why: tWhy });
  if (tState !== 'ok') findings.push({ rule: 'tsc_pool_memory_short', subject: 'land-tsc-pool', state: tState, why: tWhy, spotAsk: tState === 'fail' ? t.spotAsk : 0, deadlineMin: t.deadlineMin });
  // 2 · host refusals handed to GUARDIAN (land ledger)
  const l = R.land_host_refusal_intake;
  const refusals = rowsInWindow(input.landLines, '"refused"', since).filter(r => r.event === 'refused'
    && (r.next as Rec | undefined)?.owner === 'GUARDIAN' && l.reasons.some(x => String(r.why ?? '').includes(`reason=${x}`)));
  const prs = [...new Set(refusals.map(r => String(r.pr)))];
  const lState = refusals.length >= l.failAt && l.failAt > 0 ? 'fail' : 'ok';
  const lWhy = `GUARDIAN 호스트 거절 ${refusals.length}/${pol.windowMin}분 · PR ${prs.slice(0, 6).map(p => `#${p}`).join(' ') || '-'}`;
  readings.push({ rule: 'land_host_refusal_intake', state: lState, why: lWhy });
  if (lState === 'fail') findings.push({ rule: 'land_host_refusal_intake', subject: 'land-host-refusals', state: 'fail', why: lWhy, spotAsk: l.spotAsk, deadlineMin: l.deadlineMin });
  // 3 · stranded capacity: healthy non-HQ host the routing rule drops for CPU while its RAM is free
  const s = R.stranded_capacity; let stranded = 0; const kept: string[] = [];
  for (const f of input.facts) {
    if (f.hq || (f.health && f.health !== 'healthy') || typeof f.memAvailGb !== 'number' || typeof f.load1 !== 'number' || typeof f.ncpu !== 'number' || !f.ncpu) continue;
    const why = busyWhy(f, input.capacity);
    if (!why || !/^(free cores|load\/cpu) /.test(why) || f.memAvailGb < s.memAvailGbMin) continue;
    // KNOB-KEPT-UNTIL: someone gave this host its values until a moment. Being routed out is then meant, not a waste.
    const until = keptUntil(f, now);
    if (until) { kept.push(`${f.host} kept until ${until.toISOString()}`); continue; }
    stranded++;
    findings.push({ rule: 'stranded_capacity', subject: f.host, state: 'warn', why: `${f.host} RAM ${Math.round(f.memAvailGb)} GB 여유인데 라우팅 제외(${why})`, spotAsk: 0, deadlineMin: s.deadlineMin });
  }
  readings.push({ rule: 'stranded_capacity', state: stranded ? 'warn' : 'ok', why: [`stranded ${stranded}`, ...kept].join(' · ') });
  // 4 · gate-role spot workers below the tsc floor
  if (input.tscFloorGb === null || input.spots === null) readings.push({ rule: 'spot_tsc_floor', state: 'unknown', why: input.tscFloorGb === null ? 'tsc floor unreadable' : 'spot fleet unreadable' });
  else {
    let under = 0; const unread: string[] = [];
    for (const w of input.spots) {
      if (w.state !== 'ready' || !(w.roles ?? []).includes('gate')) continue;
      const ram = spotRamGiB(w.why);
      if (ram === null) { unread.push(w.host); continue; }   // a ready gate worker whose RAM is not readable is unmeasured, not ok
      const gateOnly = !(w.roles ?? []).includes('hand');
      const hostFloor = input.tscFloorFor?.(w.host, gateOnly) ?? (gateOnly ? input.gateSpotTscFloorGb ?? input.tscFloorGb : input.tscFloorGb);
      if (ram >= hostFloor) continue;
      under++;
      findings.push({ rule: 'spot_tsc_floor', subject: w.host, state: 'fail', why: `${w.host} RAM ${ram} GB < tsc floor ${hostFloor} GB · gate role (0 tsc slots)`, spotAsk: 0, deadlineMin: R.spot_tsc_floor.deadlineMin });
    }
    readings.push({ rule: 'spot_tsc_floor', state: under ? 'fail' : unread.length ? 'unknown' : 'ok', why: `gate spot < floor ${under}${unread.length ? ` · RAM 미측정 ${unread.slice(0, 4).join(',')}` : ''}` });
  }
  return { readings, findings };
}

/** One desired-state row per (rule · subject · hour) — the GUARDIAN consume duty reads `finding` · `state: open` · `deadline`. */
export function prescriptionRow(f: RubricFinding, pol: CapacityRubricPolicy, now: Date): Rec {
  const hour = now.toISOString().slice(0, 13);
  return { v: 1, finding: `capacity-rubric:${f.rule}:${f.subject}:${hour}`, kind: 'capacity', agent: 'GUARDIAN', address: 'GUARDIAN',
    host: f.rule === 'stranded_capacity' || f.rule === 'spot_tsc_floor' ? f.subject : '-', sign: f.rule, action: pol.prescribe.hygieneClass,
    hygiene_class: pol.prescribe.hygieneClass, why: f.why, state: 'open', openedAt: now.toISOString(),
    deadline: new Date(now.getTime() + f.deadlineMin * MIN).toISOString(), by: 'capacity-rubric' };
}

// ── live ────────────────────────────────────────────────────────────────────────────────────────────────────────────
function tail(path: string, bytes: number): string {
  if (!existsSync(path)) return '';
  const fd = openSync(path, 'r');
  try { const size = fstatSync(fd).size; const n = Math.min(size, bytes); const b = Buffer.alloc(n); readSync(fd, b, 0, n, size - n); return b.toString('utf8'); } finally { closeSync(fd); }
}
/** stateRoot = the instance state (GUARDIAN's desired-state ledger) · root = the RES graph-state (spot ask · this node's own ledger). */
/** One knob write the rubric asked for (GUARDIAN-CAPACITY-KNOBS-IN-LEDGER) — the registry door's answer, kept in the run row. */
export interface KnobWrite { host: string; rule: RubricId; knobs: Readonly<Record<string, number>>; result: string; why: string }
export interface RubricDeps {
  stateRoot: string; root: string; now: Date; policy: CapacityRubricPolicy; input: () => RubricInput;
  /** The world-registry write door (live: liveWriteKnobs = host-registry.ts writeHost as loop:guardian · range-checked and audited
   *  there) · absent = no knob write (a replay without a ledger). */
  writeKnobs?: (host: string, knobs: Readonly<Record<string, number>>, reason: string) => { result: string; why: string };
}
/** The live door: `eln world host set <host> --cap k=v --by loop:guardian --reason …` (one audited world-actor row, or a refusal row). */
export function liveWriteKnobs(host: string, knobs: Readonly<Record<string, number>>, reason: string): { result: string; why: string } {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const hr = require('../resource-ledger/host-registry.js') as typeof import('../resource-ledger/host-registry.js');
  const plan = hr.writeHost({ op: 'set', host, by: 'loop:guardian', reason, capacity: knobs });
  try { // the next read in this process sees the new row
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js')).resetResourceFactsCache();
  } catch { /* cache reset is best effort */ }
  return { result: plan.result, why: plan.why };
}
export function runCapacityRubric(d: RubricDeps): Rec {
  const { readings, findings } = capacityRubric(d.input(), d.policy, d.now);
  const ledger = join(d.stateRoot, d.policy.prescribe.ledger);
  const known = new Set(tail(ledger, 2_000_000).split('\n').filter(x => x.includes('"capacity-rubric:')).map(x => { try { return String((JSON.parse(x) as Rec).finding); } catch { return ''; } }));
  // GUARDIAN-CAPACITY-KNOBS-IN-LEDGER: a host finding with a knob prescription pulls the lever at once — the registry write door
  // (range-checked · audited · noop when the row already holds it). The card below stays the trail; the next pick reads the row.
  const knobWrites: KnobWrite[] = [];
  const write = d.writeKnobs;
  const hosts = new Map((write ? d.input().facts : []).map(f => [f.host, f] as const));
  for (const f of write ? findings : []) {
    const knobs = d.policy.knobRx[f.rule];
    if (!knobs || !Object.keys(knobs).length || (f.rule !== 'stranded_capacity' && f.rule !== 'spot_tsc_floor') || keptUntil(hosts.get(f.subject), d.now)) continue;
    let out: { result: string; why: string };
    try { out = write!(f.subject, knobs, `capacity-rubric:${f.rule} — ${f.why}`.slice(0, 300)); }
    catch (error) { out = { result: 'error', why: error instanceof Error ? error.message : String(error) }; }
    knobWrites.push({ host: f.subject, rule: f.rule, knobs, ...out });
  }
  // a knob write the door did not apply (refused · proposed · error) is not a fix: its finding's card says so and the node's
  // outcome is knob-refused (terra #46009 r1 — never «ok» over a failed lever). noop = the row already holds it = fine.
  const failedWrite = new Map(knobWrites.filter(k => k.result !== 'applied' && k.result !== 'noop').map(k => [`${k.rule}:${k.host}`, k] as const));
  const rows = findings.map(f => {
    const row = prescriptionRow(f, d.policy, d.now); const k = failedWrite.get(`${f.rule}:${f.subject}`);
    return k ? { ...row, why: `${String(row.why)} · knob write ${k.result}: ${k.why}`.slice(0, 600), knobWrite: { result: k.result, why: k.why } } : row;
  }).filter(r => !known.has(String(r.finding)));
  mkdirSync(dirname(ledger), { recursive: true });
  for (const r of rows) appendFileSync(ledger, `${JSON.stringify(r)}\n`);
  // spot ask: the larger of the standing ask and this one (never lowers a fresher ask the KPI graph wrote)
  const root = d.root; const want = Math.max(0, ...findings.map(f => f.spotAsk));
  const inp = d.input(); const floor = inp.gateSpotTscFloorGb ?? inp.tscFloorGb; let asked = 0;   // an asked spot starts gate-only
  if (want > 0) {
    // merge with a standing ask field by field — never lower its count, its RAM floor or its deadline (terra #46008 r1 must-fix 1)
    const p = spotAskPath(root);
    const cur = readSpotAsk(root, d.now);
    let curMem: number | null = null; try { const m = (JSON.parse(readFileSync(p, 'utf8')) as Rec).minMemGb; curMem = cur && typeof m === 'number' ? m : null; } catch { /* none */ }
    const extra = Math.max(cur?.extra ?? 0, want);
    const minMem = Math.max(curMem ?? 0, floor ?? 0);
    const until = new Date(Math.max(Date.parse(cur?.until ?? '') || 0, d.now.getTime() + d.policy.prescribe.spotAskTtlMin * MIN)).toISOString();
    if (!cur || extra > cur.extra || minMem > (curMem ?? 0)) {
      mkdirSync(dirname(p), { recursive: true }); const tmp = `${p}.${process.pid}.tmp`;
      const why = `${cur ? `${cur.why} · ` : ''}capacity-rubric: ${findings.filter(f => f.spotAsk > 0).map(f => f.rule).join(' · ')}`.slice(0, 400);
      writeFileSync(tmp, `${JSON.stringify({ extra, why, until, by: 'GUARDIAN', ...(minMem > 0 ? { minMemGb: minMem } : {}) }, null, 1)}\n`);
      renameSync(tmp, p); asked = extra;
    }
  }
  const row = { at: d.now.toISOString(), readings, findings: findings.length, prescribed: rows.map(r => r.finding), spotAsk: asked, knobWrites };
  const own = join(root, 'capacity-rubric'); mkdirSync(own, { recursive: true });
  appendFileSync(join(own, 'ledger.jsonl'), `${JSON.stringify(row)}\n`);
  return { outcome: failedWrite.size ? 'knob-refused' : 'ok', ...row };
}

function liveDeps(): RubricDeps {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { seatStateRoot } = require('../seat/seat-identity.js') as typeof import('../seat/seat-identity.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
  const seatState = process.env.ELANOUS_SEAT_STATE ?? seatStateRoot();
  const stateRoot = process.env.ELANOUS_STATE_DIR ?? effectiveInstanceRoot();
  const policy = loadCapacityRubricPolicy();
  let cached: RubricInput | null = null;
  return { stateRoot, root: resRoot(seatState), now: new Date(), policy, writeKnobs: liveWriteKnobs, input: () => {
    if (cached) return cached;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rf = require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const lc = require('../land-graph/land-checks-remote.js') as typeof import('../land-graph/land-checks-remote.js');
    let slots: ReturnType<typeof lc.loadLandChecksPolicy>['slots'];
    try { slots = lc.loadLandChecksPolicy().slots; } catch { /* unmeasured */ }
    let spots: SpotWorkerRow[] | null = null; try { const w = (JSON.parse(readFileSync(join(resRoot(seatState), 'spot-workers', 'fleet.json'), 'utf8')) as { workers?: unknown }).workers; spots = Array.isArray(w) ? w as SpotWorkerRow[] : null; } catch { /* unreadable → unmeasured */ }
    const facts = rf.resourceFacts({ fresh: true }).hosts.map(h => ({ host: h.host, ncpu: h.ncpu, load1: h.load1 ?? null, loadAt: h.loadAt ?? null, memAvailGb: h.memAvailGb ?? null, health: h.health, hq: h.hq, guardian: h.guardian }));
    cached = { trainLines: tail(join(stateRoot, 'land-graph', 'train.jsonl'), policy.tailBytes), landLines: tail(join(stateRoot, 'land-graph', 'ledger.jsonl'), policy.tailBytes),
      facts, capacity: loadCapacityPolicy(), spots, tscFloorGb: slots ? lc.memFloorGb('tsc', slots) : null,
      gateSpotTscFloorGb: slots ? lc.memFloorGb('tsc', slots, 'gate-spot') : null,
      ...(slots ? { tscFloorFor: (host: string, gateOnly: boolean) => lc.memFloorGb('tsc', lc.hostSlots(slots!, facts.find(f => f.host === host)), gateOnly ? 'gate-spot' : 'permanent') } : {}) };
    return cached;
  } };
}

if (import.meta.main) {
  try { console.log(JSON.stringify(runCapacityRubric(liveDeps()))); }
  catch (error) { console.log(JSON.stringify({ outcome: 'error', error: error instanceof Error ? error.message : String(error) })); process.exitCode = 1; }
}
