// TC queue snapshots. Only this door appends. A zero or a hold replaces the preceding
// observation before aggregation, so repeated ticks and upstream outages cannot inflate supply.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { deriveCadenceClock, loadReleaseCadencePolicy } from '../release-cadence/index.js';
import { readStageSignals, stageSignalsPath } from '../stage-slots/live.js';
import { stageSignals } from '../stage-slots/index.js';
import { readLatestTable, tailSince } from './live.js';
import type { SpotDeps, StageSlots } from '../../res-graphs/spot-workers.js';

const MIN = 60_000;
const windows = { '15m': 15, '1h': 60, '4h': 240 } as const;
type Window = keyof typeof windows;
const sources = {
  pregate: ['GATE','B-PREGATE'], land: ['GATE','B-SHARD'], test: ['GATE','B-SHARD'],
  pwa: ['GATE','B-PWA'], win: ['GATE','B-WIN'], device: ['GATE','B-DEVICE'],
  fleet: ['FLEET','B-FLEET'], pod: ['FLEET','B-POD'],
  review: ['REVIEW','B-REVIEW'], judge: ['REVIEW','B-REVIEW'],
  rail: ['RELEASE','B-RELEASE'], cut: ['RELEASE','B-RELEASE'], mac: ['RELEASE','B-MAC'],
  hand: ['DISPATCH','B-HAND'], mission: ['DISPATCH','B-MISSION'], relay: ['DISPATCH','B-RELAY'],
} as const;
type Source = keyof typeof sources;
type Bundle = (typeof sources)[Source][1];
type Row = { at: string; source: Source; producer: string; bundle: Bundle; window: Window; slot_min: number; servable: boolean };
const ledger = (root: string) => join(root, 'capability-demand.jsonl');
const clamp = (v: number, max: number) => {
  if (!Number.isFinite(v)) throw Error('Invalid capability demand policy');
  return Math.min(max, Math.max(1, v));
};
function policy() {
  const p = parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/capability-demand.yaml'), 'utf8'));
  return {
    kpi: () => ({ hit: clamp(p.warm_hit_min, windows['15m']), diskEta: clamp(p.disk_restore_eta_min, windows['1h']),
      bytes: Math.floor(clamp(p.kpi_tail_bytes, 64 * 1024 * 1024)), horizon: windows['15m'] }),
    age: clamp(p.max_age_min, windows['1h']), pathAge: clamp(p.path_max_age_min, windows['1h']),
    history: clamp(p.history_min, windows['4h']),
    bytes: Math.floor(clamp(p.tail_bytes, 4 * 1024 * 1024)),
    cut: clamp(p.cut_lead_min, windows['4h']), mac: clamp(p.mac_lead_min, windows['4h']),
    phase: (warm: boolean) => clamp(p.phase_multiplier[warm ? 'pre_cut' : 'normal'], 10),
    minutes: (bundle: Bundle) => clamp(p.service_min[bundle], windows['4h']),
  };
}

export const capabilityKpiPolicy = () => policy().kpi();
export function launchBundle(stage: string) {
  if (stage.startsWith('warm/')) return stage.slice('warm/'.length);
  const source = stage === 'impl' ? 'fleet' : stage;
  return Object.hasOwn(sources, source) ? sources[source as Source][1] : null;
}

function writeDemand(root: string, rows: Row[]) {
  mkdirSync(root, { recursive: true });
  appendFileSync(ledger(root), rows.map(r => JSON.stringify(r) + '\n').join(''));
}

/** GUARDIAN, HEAL and the flow council share this projection. Windows overlap, never sum them. */
export function readCapabilityDemand(root: string, now: number) {
  const p = policy(), since = now - Math.max(p.age, p.pathAge) * MIN;
  const latest = new Map<string, Row>();
  for (const raw of tailSince(ledger(root), p.bytes, since)?.rows ?? []) {
    const r = raw as Row, at = Date.parse(r.at);
    if (!(at >= since && at <= now) || !Object.hasOwn(sources, r.source) || !Object.hasOwn(windows, r.window)
      || sources[r.source][0] !== r.producer || sources[r.source][1] !== r.bundle || typeof r.servable !== 'boolean'
      || !Number.isFinite(r.slot_min) || r.slot_min < 0) continue;
    const age = r.source === 'pwa' || r.source === 'win' ? p.pathAge : p.age;
    if (now - at > age * MIN) continue;
    const key = r.source + '/' + r.window;
    const previous = latest.get(key);
    if (!previous || at >= Date.parse(previous.at)) latest.set(key, r);
  }
  const bundles: Partial<Record<Bundle, Record<Window, number>>> = {};
  const blocked: Source[] = [];
  for (const r of latest.values()) {
    const b = bundles[r.bundle] ??= { '15m': 0, '1h': 0, '4h': 0 };
    if (r.servable) b[r.window] += r.slot_min;
    else if (r.window === '15m') blocked.push(r.source);
  }
  return { bundles, blocked };
}

// The overlap walk already measured these PR heads. Do not open another Git walk.
export function publishPathDemand(root: string, now: number, nodes: readonly { pr?: number; files: readonly string[] }[]) {
  const p = policy(), rows: Row[] = [], at = new Date(now).toISOString();
  for (const source of ['pwa','win'] as const) {
    const [producer, bundle] = sources[source];
    const pattern = source === 'pwa' ? /^apps\/pwa\// : /^(apps\/desktop\/|.*(?:windows|win32)\/)/;
    const prs = new Set(nodes.filter(n => n.pr && n.files.some(f => pattern.test(f))).map(n => n.pr));
    for (const window of Object.keys(windows) as Window[]) {
      rows.push({ at, source, producer, bundle, window, slot_min: prs.size * Math.min(p.minutes(bundle), windows[window]), servable: true });
    }
  }
  writeDemand(root, rows);
}

type Input = {
  asks: { pregate: number; test: number }; slots: StageSlots; hands: number; pending: number; gateMin: number;
  jobs: ReturnType<NonNullable<SpotDeps['deskJobs']>>;
};
export function publishCapabilityDemand(d: SpotDeps, input: Input) {
  const root = d.machineScale?.stateRoot ?? d.root, now = +d.now, at = d.now.toISOString();
  const p = policy(), table = readLatestTable(root, now, p.age);
  const readings = table?.readings, red = (id: string) => table?.stages?.some(s => s.id === id && s.red) ?? false;
  const history = readStageSignals(stageSignalsPath(root));
  const cadence = loadReleaseCadencePolicy();
  const clocks = cadence.slotsKst.map(slotLocal => deriveCadenceClock(cadence, d.now, { slotLocal }));
  const until = (key: 'cutAt' | 'publishAt') => Math.min(...clocks.map(c => (Date.parse(c[key]) - now) / MIN).filter(n => n >= 0));
  const cut = until('cutAt'), publish = until('publishAt');
  const phase = p.phase(cut <= p.cut);
  const count = (v?: number | null) => typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
  const queue = (id: string) => {
    const s = input.slots?.stages?.[id];
    return s?.blocked === 'no-signal' || (s?.signalAgeMin ?? 0) > p.age ? 0 : count(s?.queueDepth);
  };
  const rows: Row[] = [];
  function emit(source: Source, waiting: number, blocked = false, due = Infinity, stages: string[] = [source]) {
    const [producer, bundle] = sources[source];
    const minutes = bundle === 'B-PREGATE' ? clamp(input.gateMin, windows['4h']) : p.minutes(bundle);
    let done = 0;
    for (const stage of stages) {
      const samples = stageSignals(history, stage).filter(r => r.at <= now && r.at > now - p.history * MIN);
      const last = samples.at(-1);
      if (last && now - last.at <= p.age * MIN) waiting = Math.max(waiting, count(last.waiting));
      for (const r of samples) if (!r.carried) done += count(r.done);
    }
    for (const window of Object.keys(windows) as Window[]) {
      const horizon = windows[window];
      const forecast = window === '15m' ? 0 : done * horizon / p.history * phase;
      const units = Math.max(waiting, forecast) + Number(due <= horizon);
      rows.push({ at, source, producer, bundle, window, slot_min: Math.ceil(units * Math.min(minutes, horizon)), servable: !blocked });
    }
  }

  const jobs = input.jobs.filter(j => j.status === 'queued');
  const kinds = jobs.length
    ? (require('../gate-desk/live.js') as typeof import('../gate-desk/live.js')).loadJobKinds().kinds : null;
  const queued = (lane: string) => jobs.filter(j => j.kind && kinds?.get(j.kind)?.lane === lane).length;
  emit('pregate', Math.max(queue('pregate'), input.asks.pregate, count(readings?.pregateWaiting), queued('pregate')) + input.pending);
  emit('test', Math.max(queue('test'), input.asks.test, queued('test-run'))
    + queue('tsc') + queue('ratchet'), false, Infinity, ['test','tsc','ratchet']);
  emit('land', Math.max(queue('land'), count(readings?.trainQueue)), red('pregate') || red('review') || red('judge'));
  emit('review', Math.max(queue('review'), count(readings?.reviewWaiting)), red('pregate'));
  emit('judge', Math.max(queue('judge'), count(readings?.flow?.judge?.queue)), red('pregate') || red('review'));
  emit('rail', count(readings?.flow?.['rail-install']?.queue), red('land'));
  emit('cut', 0, false, cut - p.cut);
  emit('mac', queue('mac'), false, publish - p.mac);
  const fc = require('../fleet-conductor/graph-nodes.js') as typeof import('../fleet-conductor/graph-nodes.js');
  const goals = d.conductorDir ? Object.values(fc.readLedger({ dir: d.conductorDir }).goals) : [];
  const waiting = goals.filter(g => g?.status === 'verified' && g.route !== 'human');
  emit('fleet', waiting.length);
  const placement = waiting.length ? fc.loadFleetConductorPolicy().yield : null;
  const missions = placement && !placement.forcedCapsule ? waiting.filter(g => !g.askRunId).length : 0;
  emit('mission', Math.max(queue('mission'), missions));
  emit('relay', Math.max(queue('relay'), waiting.length - missions + (placement?.missionRelay ? missions : 0) + (red('pregate') ? 0 : queue('review'))));
  let pods = queue('pod');
  if (existsSync(join(root, 'harness/queue.json'))) {
    const { listHarnessQueue } = require('../../harness/harness-queue.js') as typeof import('../../harness/harness-queue.js');
    try {
      pods = Math.max(pods, listHarnessQueue({ root }).filter(r => r.status === 'queued' || r.status === 'launching').length);
    } catch { /* A damaged pod queue cannot suppress other producers. */ }
  }
  emit('pod', pods);
  emit('hand', Math.max(input.hands, count(readings?.idleWithWork), queue('impl')), false, Infinity, ['impl']);
  emit('device', Math.max(queue('device'), queue('desktop-real-device')));
  writeDemand(root, rows);
  return readCapabilityDemand(root, now);
}
