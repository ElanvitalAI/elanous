// COORD-COUNCIL-TERRAIN-SIM — the read half of the terrain map: the policies from the repo, the consumer scan of graphs/, and (live)
// the bottleneck doctor's last observation ⊕ the COS council's last minutes from the state root. Read only — the one write is the
// terrain.json snapshot when asked (eln fed terrain --write). No organ's state is touched.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync, openSync, readSync, fstatSync, closeSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parse } from 'yaml';
import { parseCouncilPolicy, type StageRow } from '../kit/pipeline-council/index.js';
import { STAGE_METER_LOG, stageMeterLogPath } from '../kit/stage-meter/paths.js';
import { buildTerrain, councilHears, familyOf, type DoctorCheck, type RnrDomain, type Terrain, type TerrainInputs } from './terrain.js';
import { computePressure, resolveTarget, type Pressure, type StageFacts, type StageOwner } from './pressure.js';

export const REPO = resolve(import.meta.dir, '../..');
/** The policies that declare signals — a mention there is the declaration, not a consumer. */
const PRODUCERS = ['graphs/policies/pipeline-council.yaml', 'graphs/policies/cos-capacity.yaml'];

function yamlFiles(dir: string, out: string[] = []): string[] {
  // Filesystem directory order is not stable across hosts; terrain consumer maps are shard evidence.
  for (const name of readdirSync(dir).sort((a, b) => a.localeCompare(b))) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) yamlFiles(p, out);
    else if (/\.ya?ml$/u.test(name)) out.push(p);
  }
  return out;
}

/** token → graphs/** files that mention it as a whole word (producers excluded). */
export function scanConsumers(root: string, tokens: readonly string[]): Record<string, string[]> {
  const out: Record<string, string[]> = Object.fromEntries(tokens.map(t => [t, [] as string[]]));
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const res = tokens.map(t => [t, new RegExp(`(^|[^A-Za-z0-9_])${esc(t)}([^A-Za-z0-9_]|$)`, 'mu')] as const);
  for (const file of yamlFiles(join(root, 'graphs'))) {
    const rel = relative(root, file);
    if (PRODUCERS.includes(rel)) continue;
    const text = readFileSync(file, 'utf8');
    for (const [t, re] of res) if (re.test(text)) out[t]!.push(rel);
  }
  return out;
}

function lastJsonl(path: string, bytes = 262_144): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  let fd: number;
  try { fd = openSync(path, 'r'); } catch { return null; }   // permission · a directory — unreadable, not a crash
  try {
    const size = fstatSync(fd).size; const len = Math.min(size, bytes); const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').trim().split('\n');
    for (let i = lines.length - 1; i >= 0; i--) { try { const v = JSON.parse(lines[i]!); if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>; } catch { /* torn line */ } }
    return null;
  } finally { closeSync(fd); }
}

export interface LiveRows { doctor: Record<string, unknown> | null; minutes: Record<string, unknown> | null }
export function readLiveRows(stateRoot: string): LiveRows {
  return {
    doctor: lastJsonl(stageMeterLogPath(stateRoot)), // TC stage meter (대표 12-21 · absorbed the doctor's observation)
    minutes: lastJsonl(join(stateRoot, 'cos', 'council', 'minutes.jsonl'), 1_048_576),
  };
}

export function loadTerrainInputs(root: string, live: LiveRows | null): TerrainInputs {
  const map = parse(readFileSync(join(root, 'graphs/policies/liaison-map.yaml'), 'utf8')) as { actors: Record<string, unknown>; rnr: { domains: Record<string, RnrDomain> } };
  const { policy, errors } = parseCouncilPolicy(parse(readFileSync(join(root, 'graphs/policies/pipeline-council.yaml'), 'utf8')), new Set(Object.keys(map.rnr.domains)));
  if (!policy) throw new Error(`pipeline-council policy: ${errors.join(' · ')}`);
  const cos = parse(readFileSync(join(root, 'graphs/policies/cos-capacity.yaml'), 'utf8')) as { doctor?: { checks?: Record<string, DoctorCheck> } };
  const doctorChecks = cos.doctor?.checks ?? {};
  const metrics = live?.doctor?.metrics && typeof live.doctor.metrics === 'object' ? Object.keys(live.doctor.metrics as object) : undefined;
  const tokens = [...new Set([...policy.signals.map(s => s.id), ...Object.keys(doctorChecks), ...(metrics ?? []).map(k => familyOf(k).replace(/:\*$/u, ''))])];
  // live mode with no readable minutes table: every stage is unmeasured (red) — never the static «all green» silence
  const table = Array.isArray(live?.minutes?.table) ? live!.minutes!.table as StageRow[]
    : live ? policy.stages.map(st => ({ id: st.id, label: st.label, owner: null, state: 'unmeasured' as const, red: [],
      unmeasured: policy.signals.filter(s => s.stage === st.id).map(s => s.id), prescription: null })) : undefined;
  const minutesMissing = !!live && !Array.isArray(live.minutes?.table);
  const unreadable = Array.isArray(live?.minutes?.unreadable) ? (live!.minutes!.unreadable as string[]) : undefined;
  return {
    council: policy, domains: map.rnr.domains, actors: new Set(Object.keys(map.actors)), doctorChecks,
    consumers: scanConsumers(root, tokens),
    ...(minutesMissing ? { unreadable: ['council-minutes'] } : {}),
    ...(metrics ? { emitted: metrics, doctor: { at: typeof live!.doctor!.at === 'string' ? live!.doctor!.at : null, metrics: live!.doctor!.metrics as Record<string, unknown>,
      ref: `${STAGE_METER_LOG}#at=${String(live!.doctor!.at ?? '?')}` } } : {}), ...(table ? { lastTable: table } : {}), ...(unreadable ? { unreadable } : {}),
  };
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The doctor's last metrics → stage facts for the pressure calc (the same numbers the council reads · null stays null). */
export function factsFromDoctor(metrics: Record<string, unknown>, at: string | null = null): StageFacts[] {
  const m = (k: string) => num(metrics[k]);
  const ev = { source: 'doctor', measuredAt: at, ref: `${STAGE_METER_LOG}#at=${at ?? '?'}` };
  const testQueued = m('test_run_queued'); const testRunning = m('test_run_running');
  return [
    { stage: 'ready', ratePerH: m('ready_to_claim_per_hour'), rateSignal: 'ready_to_claim_per_hour', ...ev },
    { stage: 'claim', ratePerH: null, unanswered: m('claim_requests_unanswered'), waitSignal: 'claim_requests_unanswered', ...ev },
    { stage: 'impl', ratePerH: null, unanswered: m('stalled_hands'), waitSignal: 'stalled_hands', ...ev },
    // gate slots: demanded = the waiting gates · have = the desk room (free slots) · room 0 with gates waiting = room is the bound
    { stage: 'pregate', ratePerH: null, unanswered: m('pregate_waiting'), waitSignal: 'pregate_waiting', ...ev,
      resource: { name: 'pregate_desk_room', have: m('pregate_desk_room'), perItemMin: null, room: m('pregate_desk_room'), demanded: m('pregate_waiting') } },
    { stage: 'judge', ratePerH: null, unanswered: testQueued !== null && testRunning !== null ? (testRunning === 0 ? testQueued : 0) : null, waitSignal: 'test_run_queued_while_none_running', ...ev },
    { stage: 'land', ratePerH: m('lands_per_hour'), rateSignal: 'lands_per_hour', ...ev },
  ];
}

export function ownersOf(terrain: Terrain): Record<string, StageOwner> {
  return Object.fromEntries(terrain.stages.map(s => [s.id, { owner: s.owner, doors: s.doors }]));
}

export function livePressure(terrain: Terrain, inp: TerrainInputs, live: LiveRows, target: { phase: number | null; standing: number }, now: Date): Pressure | null {
  const metrics = live.doctor?.metrics;
  if (!metrics || typeof metrics !== 'object') return null;
  return computePressure({ target: resolveTarget(target.phase, target.standing), order: inp.council.stages.map(s => s.id),
    facts: factsFromDoctor(metrics as Record<string, unknown>, typeof live.doctor?.at === 'string' ? live.doctor.at : null), owners: ownersOf(terrain), dueMin: inp.council.meeting.due_min, now, supplier: 'GUARDIAN' });
}

export function writeTerrain(stateRoot: string, doc: unknown): string {
  const dir = join(stateRoot, 'cos', 'council'); mkdirSync(dir, { recursive: true });
  const path = join(dir, 'terrain.json');
  writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify(doc, null, 1)); renameSync(`${path}.${process.pid}.tmp`, path);
  return path;
}

export { buildTerrain, councilHears };
