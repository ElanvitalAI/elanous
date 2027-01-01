// FED-AUDITOR owns observation. RECOVERY gets stable fingerprints and changing evidence separately.
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { landTrainQueuePath, parseQueue, trainAsidesPath, type TrainAsides } from '../../land-graph/train/queue.js';
import { mainStatus } from '../../land-graph/train/main-status.js';
import { opsNumber, policiesDir } from '../ops-values/reader.js';
import { appendJsonl, readJson, writeJsonAtomic } from '../homeostasis/ledger.js';
import { readTailRows } from '../pipeline-check/probes.js';
import { installedRunner, type ActRunner } from '../landing-audit/live.js';
import { acquireTickLock } from '../tick-lock/index.js';
import { openTriggerRegistry, listTriggers } from '../../loops/trigger-registry.js';
import { liveTrainRepo } from '../host-paths/live.js';
import { readOpenPrSnapshotFile } from '../gh-governor/open-pr-snapshot.js';

import { settleCuts, watchHeal, watchHealPolicy } from './heal.js';
import type { SurgeryPorts } from './surgery.js';
import { observeAxes, type Inventory } from './axes.js';

const minute = 60_000;
const yaml = (file: string) => parse(readFileSync(join(policiesDir(), file + '.yaml'), 'utf8'));
type Sample = { at: number; count: number };
/** What a stop is read from. While that can be read and the stop is not seen in it, it is over.
 *  A stop missing here never closes: two batch requeues of 12-23 10:24 stood «escalated» all day and got a new repair every 25 minutes. */
const LINES = ['train', 'queue'];
const TRAIN_LOG = ['train'];
export const READS: Readonly<Record<string, readonly string[]>> = {
  'Main RED': ['origin/main'], 'Main status stale': ['origin/main'], 'Main log unreadable': ['origin/main'], 'Landing rate below target': ['origin/main', 'git count'],
  'Landing freeze unreadable': [], 'Loop windows folded': ['loop windows'],
  'Open PR growth': ['open-prs'], 'PR inventory below target': ['open-prs'], 'PR triage does not finish': ['open-prs'],
  'Train stalled': LINES, 'Unmeasured train checks': TRAIN_LOG, 'Host environment suspected': TRAIN_LOG, 'Batch requeue': TRAIN_LOG, 'Receipt regate spike': TRAIN_LOG,
};
export const CUSTOM_CLOSURE_LINES = [
  'Gate capacity low',
  'Organ tick stale',
  'Fleet canary below target',
  'Fleet placement below target',
  'Fleet wave paused',
  'Train wakes nobody',
  'Stale cells awaiting dispatch',
] as const;
type CustomClosureLine = (typeof CUSTOM_CLOSURE_LINES)[number];
export const CLOSURE_RULES: ReadonlySet<string> = new Set([
  ...Object.keys(READS),
  ...CUSTOM_CLOSURE_LINES,
]);
type Hit = { line: string; ref: string; evidence: string; writer?: string };
type State = {
  started: number; organStarted?: Record<string, number>; samples: Sample[]; sent: string[]; alerts: string[]; digestAt: number; summary: string[];
  pending: Record<string, Hit>; urgent: Record<string, string>; muteSince?: number;
};
type Ports = {
  git: GitRun; door: ActRunner; post?(body: string): void; surgery?: SurgeryPorts; snapshot: (Sample & { prs?: Inventory }) | null; hosts(lane: string): readonly string[] | null;
  decisions: { id: string; category: string; refs?: string[] }[];
};

/** Every tick file WATCH looks at: its period, writer and optional registered trigger. */
function organPeriods(): Record<string, { minutes: number; graph: string; writer: string }> {
  const periods: Record<string, { minutes: number; graph: string; writer: string }> = {};
  for (const id of ['op-landing-auditor', 'op-ceo-tick', 'pipeline-council', 'capacity-council', 'stage-meter']) {
    const { goal, trigger, failure } = yaml('../triggers/' + id).loop;
    const step = /^(?:\*\/(\d+)|\d+) \* \* \* \*$/.exec(trigger.cron);
    if (!step) throw Error('Unknown organ period ' + id);
    const cronMin = Number(step[1] ?? 60);
    const deadlineMin = typeof failure?.goal_deadline_min === 'number' && Number.isFinite(failure.goal_deadline_min)
      ? failure.goal_deadline_min : 0;
    periods[goal.path.replace('{stateRoot}/', '')] = { minutes: Math.max(cronMin, deadlineMin), graph: id, writer: id };
  }
  for (const id of ['steward-mail']) {
    const agent = yaml('../loop-agents/' + id + '/agent');
    periods[`loop-agents/${id}/last-tick.json`] = { minutes: agent.policies?.heartbeat_every_min ?? Number(agent.wake.trigger.cron.split(' ')[0].slice(2)), graph: '', writer: id };
  }
  return periods;
}

export function catchTick(root: string, now: number, io: Ports) {
  const home = join(root, 'loop-agents/fed-auditor/catch');
  mkdirSync(home, { recursive: true });
  const lock = acquireTickLock(home, new Date(now));
  if (lock.held) throw Error('Catch tick already running');
  try {
    const file = join(home, 'state.json');
    const previous = readJson<State>(file);
    if (!previous && existsSync(file)) throw Error('Unreadable catch delivery state');
    const state: State = previous ?? { started: now, samples: [], sent: [], alerts: [], digestAt: now, summary: [], pending: {}, urgent: {} };
    const p = (key: string) => opsNumber('director-catch.yaml#' + key, root);
    const hits = new Map<string, Hit>(), alerts = new Map<string, string>();
    const hit = (line: string, ref: string, evidence: string, writer?: string) =>
      hits.set(line + ':' + ref, { line, ref, evidence, ...(writer ? { writer } : {}) });
    // REPAIR-CELL-CARRIES-ITS-EVIDENCE: the ledger is a file of HQ; a hand on another host reads only what the cell says. So the rows go along.
    const quote = (rows: Iterable<Record<string, unknown>>) => [...rows].slice(-4).map(r => '\nrow ' + JSON.stringify(r).slice(0, 420)).join('');
    const age = (r: Record<string, unknown>) => (now - Date.parse(String(r.at))) / minute;
    const tail = (path: string) => existsSync(path) ? readTailRows(path, p('tail_bytes')).filter(r => !r.synthetic && age(r) >= 0) : [];
    const train = join(root, 'land-graph/train.jsonl');
    const rows = tail(train);
    const queue = landTrainQueuePath(root);
    const waiting = existsSync(queue) ? parseQueue(readFileSync(queue, 'utf8')).filter(q => !/\bparked:/i.test(q.note) && !q.note.includes('reboard-wait:')) : [];
    const green = new Set<number>();
    const stall = p('stall_min'), receipt = p('receipt_min'), checks = p('checks_min'), hostWindow = p('host_min'), wakeMin = p('train_wake_min');
    const requests = new Map<string, Record<string, unknown>[]>();
    const votes = new Map<string, { refs: string[]; hosts: Map<string, string>; rows: Map<string, Record<string, unknown>> }>();
    const unmeasured: Record<string, unknown>[] = [];
    const batchLimit = p('batch');
    let landed = false, total = 0, unknown = 0;
    for (const r of rows) {
      const mins = age(r), pr = Number(r.pr);
      if (r.event === 'train.green-intake') green.add(pr);
      if (r.event === 'train.landed' || r.event === 'individual.landed' || r.event === 'train.landed-by-other') green.delete(pr);
      if ((r.event === 'train.landed' || r.event === 'individual.landed') && mins <= stall) landed = true;
      if (r.event === 'train.receipt-regate' && r.action === 'requested' && mins <= receipt && pr && r.head) {
        const key = pr + '@' + (r.from ?? r.head);
        requests.set(key, [...(requests.get(key) ?? []), r]);
      }
      if (r.event === 'train.check' && mins <= checks && ['red', 'green', 'unmeasured'].includes(String(r.verdict))) {
        total++;
        if (r.verdict === 'unmeasured') { unknown++; unmeasured.push(r); }
      }
      if (r.event === 'train.serve-done' && mins <= checks && Array.isArray(r.requeued)) {
        const groups = Array.isArray(r.requeueGroups) ? r.requeueGroups : [r.requeued];
        for (const cars of groups) if (Array.isArray(cars) && new Set(cars).size > batchLimit)
          hit('Batch requeue', String(r.run ?? r.at) + '/' + cars[0], train + ' cars=' + cars.join(',') + quote([r]));
      }
      if (r.event === 'train.shard-attempt' && mins <= hostWindow && typeof r.host === 'string' && (r.verdict === 'red' || r.verdict === 'green')) {
        // A row of an older version names no main: nothing proves two such rows measured the same code, so it is no vote.
        if (r.infra || typeof r.main !== 'string' || !r.main) continue;
        // The train records one verdict for the entire sorted carsKey, base main sha, and check mode (pretsc · fast · full).
        const mode = r.pretsc ? 'pretsc' : r.fast ? 'fast' : 'full';
        const key = JSON.stringify([r.shard, r.carsKey, r.main, mode]);
        let batch = votes.get(key);
        if (!batch) {
          let cars;
          try { cars = JSON.parse(String(r.carsKey)); } catch { continue; }
          if (!Array.isArray(cars)) continue;
          const refs = cars.filter(car => Array.isArray(car) && car[0] && car[1])
            .map(car => car[0] + '@' + car[1] + '/' + r.shard);
          batch = { refs, hosts: new Map(), rows: new Map() };
          votes.set(key, batch);
        }
        batch.hosts.set(r.host, r.verdict); batch.rows.set(r.host, r);
      }
    }
    if (!landed && existsSync(train) && waiting.some(q => green.has(q.pr) || q.note.includes('green-intake'))) {
      // Someone else can land it too: main moving is landing (12-23: this stood while main took 20 pull requests in 40 min).
      const moved = io.git(['rev-list', '--first-parent', '--count', '--since=' + new Date(now - stall * minute).toISOString(), 'origin/main']);
      if (moved.status !== 0 || !(Number(moved.stdout) > 0)) hit('Train stalled', 'land', train + ' no landings in ' + stall + 'm');
    }
    // TRAIN-WAKES-WHILE-IT-PICKS: read from what the train holds now. A long wait has left the end of the ledger, and a PR called back from a
    // review hold says nothing about those that wait for a check.
    const asides = (() => {
      try {
        const value = JSON.parse(readFileSync(trainAsidesPath(root), 'utf8')) as TrainAsides;
        const at = Date.parse(value.at);
        if (!Number.isFinite(at) || at > now || now - at > p('period_min') * p('periods') * minute ||
          !Array.isArray(value.waiting) || !value.waiting.every(w => Number.isInteger(w.pr) && Number.isFinite(Date.parse(w.since))) ||
          !(value.called === null || (typeof value.called === 'string' && Number.isFinite(Date.parse(value.called))))) return null;
        return value;
      } catch { return null; }
    })();
    const old = (at: string) => now - Date.parse(at) >= wakeMin * minute;
    const waits = (asides?.waiting ?? []).filter(w => old(w.since)).map(w => w.pr);
    if (waits.length && (!asides!.called || old(asides!.called))) hit('Train wakes nobody', 'land', `${trainAsidesPath(root)} ${waits.length} PRs stand aside for a check for ${wakeMin}m or more, none was called back: ${waits.slice(0, 10).join(',')}`);
    const limit = p('requests');
    for (const [key, asked] of requests) if (asked.length > limit) hit('Receipt regate spike', key, train + ' requests=' + asked.length + quote(asked));
    // FAIL-STRUCT-AA5A00AA9F5ADEAFAD4E-256: a quiet window with one unmeasured car is not a
    // signal — the train re-checks unmeasured cars on the next pool hosts (LAND-NO-SPIN b),
    // so a single row flashes 100% > 30% and re-submitted the same loop failure 11 times.
    // The signal now needs at least unmeasured_min unmeasured rows in the window, like the
    // other absolute guards (batch: 3, requests: 3, eligible: 2) in this policy.
    if (unknown >= p('unmeasured_min') && unknown * 100 > total * p('unmeasured_pct')) hit('Unmeasured train checks', 'land', train + ' ' + unknown + '/' + total + quote(unmeasured));
    for (const { refs, hosts, rows: seen } of votes.values()) if (new Set(hosts.values()).size > 1)
      for (const ref of refs) hit('Host environment suspected', ref, train + ' ' + JSON.stringify([...hosts]) + quote(['green', 'red'].flatMap(v => [...seen.values()].filter(r => r.verdict === v).slice(-2)))); // both sides, or the rows prove no disagreement

    const head = io.git(['rev-parse', '--verify', 'origin/main']);
    const sha = head.stdout.trim(), window = p('rate_min');
    const missing: string[] = [];
    if (!asides) missing.push('train asides');
    if (!existsSync(train)) missing.push('train');
    if (!existsSync(queue)) missing.push('queue');
    if (head.status === 0 && sha) {
      const count = io.git(['rev-list', '--first-parent', '--count', '--since=' + new Date(now - window * minute).toISOString(), sha]);
      if (count.status !== 0 || !/^\d+$/.test(count.stdout.trim())) missing.push('git count');
      else if (Number(count.stdout) * 60 < window * opsNumber('throughput-targets.yaml#targets.lands_per_hour', root))
        hit('Landing rate below target', 'main', sha + ' first-parent count=' + count.stdout.trim() + '/' + window + 'm');
      const { stale, movedGreen, row } = mainStatus(root, new Date(now), sha);
      if (stale && !movedGreen) hit('Main status stale', 'main', sha + ' checked=' + row?.checkedAt + ' head=' + row?.head);
      else if (!stale && row?.status === 'red') {
        hit('Main RED', sha, 'land-rail/main-status.json ' + JSON.stringify({ head: sha, failingChecks: row.failingChecks, ratchetNames: row.ratchetNames }));
        alerts.set(sha, 'Main RED ' + sha);
      }
    } else missing.push('origin/main');
    const minHosts = p('eligible');
    const lanes: string[] = yaml('director-catch').lanes;
    const missingGateLanes = new Set<string>();
    for (const lane of lanes) {
      let laneHosts: readonly string[] | null = null;
      try { laneHosts = io.hosts(lane); } catch { laneHosts = null; }
      if (!laneHosts) {
        missingGateLanes.add(lane);
        missing.push(`gate-capacity:${lane}`);
        continue;
      }
      const hosts = new Set(laneHosts);
      if (hosts.size < minHosts) hit('Gate capacity low', lane, 'eligible=' + [...hosts].join(','));
    }
    if (lanes.length > 0 && missingGateLanes.size === lanes.length) missing.push('gate-capacity');
    let decrease: number | null = null;
    const s = io.snapshot, period = p('period_min');
    if (s && s.at <= now && now - s.at <= period * minute) {
      state.samples = state.samples.filter(x => s.at - x.at <= (60 + period) * minute);
      const base = state.samples.filter(x => s.at - x.at >= 60 * minute).at(-1);
      if (base) decrease = (base.count - s.count) * 60 * minute / (s.at - base.at);
      if (base && (s.count - base.count) * 60 * minute > p('growth') * (s.at - base.at))
        hit('Open PR growth', 'open-prs', base.count + ' to ' + s.count);
      if (state.samples.at(-1)?.at !== s.at) state.samples.push({ at: s.at, count: s.count });
    } else missing.push('open-prs');
    const axes = observeAxes(root, now, missing.includes('open-prs') ? null : s, decrease, p, hit, missing);
    const multiple = p('periods');
    // A trigger can change its goal while the watcher is running. Only count
    // time spent watching this path, dropping retired goals on each pass.
    const organStarted: Record<string, number> = {};
    const periods = organPeriods();
    const operatedGraphs = (() => {
      const db = openTriggerRegistry(root);
      try { return new Set(listTriggers(db).filter(r => r.stage !== 'retired').map(r => r.graphId)); }
      finally { db.close(); }
    })();
    const isOperated = (graph: string) => !graph || operatedGraphs.has(graph);
    for (const [path, { graph, minutes, writer }] of Object.entries(periods)) {
      // FU-RECOVERY-ED73E9CB7F4D3799AC1C-14: the declarations name organs the registry has never operated on this root
      // (x15 on an old instance, 0 traces anywhere now). A declared-but-never-run organ is not a dead loop — only a
      // registry-operated organ (stage ≠ retired) can go stale; that death stays detected exactly as before.
      const operated = isOperated(graph);
      const stamp = operated ? statSync(join(root, path), { throwIfNoEntry: false })?.mtimeMs : undefined;
      organStarted[path] = state.organStarted?.[path] ?? now;
      if (!operated) continue;
      if (!stamp) missing.push(path);
      if (now - (stamp ?? organStarted[path]) > minutes * multiple * minute)
        hit('Organ tick stale', path, stamp ? 'last=' + new Date(stamp).toISOString() : 'No tick since watcher start', writer);
    }
    state.organStarted = organStarted;
    for (const d of io.decisions) if (['money', 'security', 'secret', 'irreversible'].includes(d.category) || d.refs?.includes('gap:policy'))
      alerts.set(d.id, (d.category === 'money' ? 'Cost approval' : 'CEO decision') + ' required ' + d.id);
    for (const r of tail(join(root, 'elan/organs/op/decisions.jsonl')))
      if (age(r) <= period && r.tier === 'critical' && r.reason === 'tag money') alerts.set(String(r.key), 'Cost decision ' + r.key);

    state.sent = state.sent.filter(k => hits.has(k));
    state.alerts = state.alerts.filter(k => alerts.has(k));
    for (const [k, v] of hits) if (!state.sent.includes(k)) state.pending[k] = v;
    for (const [k, v] of alerts) if (!state.alerts.includes(k)) state.urgent[k] = v;
    const save = () => writeJsonAtomic(file, state);
    save();
    const timeout = p('door_ms');
    // WATCH-SECOND-ROUTE: what the watch saw always reaches someone. A door killed at its time limit has no answer (rc null): on
    // 12-22 14:12 the digest had arrived and the tick still failed as «refused» and sent it again. Unconfirmed or refused, the same
    // text goes once to the Director's mailbox, written in this process: a second command took over 10 s on the same loaded HQ and was killed too.
    const said = (r: { rc: number | null; out: string }) => r.rc === null ? `no answer in ${timeout} ms` : `rc ${r.rc} ${r.out}`.trim();
    let undelivered = '', heard = false;
    const send = (...args: string[]) => {
      const first = io.door(args, timeout);
      if (first.rc === 0) return heard = true;
      if (io.post) try { io.post(args.at(-1)!); return heard = true; } catch (e) { undelivered = ` · notify ${said(first)} · mail ${String(e).slice(0, 120)}`; return false; }
      const second = io.door(['msg', 'post', '--from', 'FED-AUDITOR', '--to', 'DIRECTOR', '--kind', 'report', '--body', args.at(-1)!], timeout);
      if (second.rc === 0) return heard = true;
      undelivered = ` · notify ${said(first)} · mail ${said(second)}`;
      return false;
    };
    for (const [k, text] of Object.entries(state.urgent)) if (send('notify', '--kind', 'ops-alert', text)) {
      state.alerts.push(k); delete state.urgent[k]; save();
    }
    for (const key of axes.active) { const split = key.lastIndexOf(':'); hit(key.slice(0, split), key.slice(split + 1), JSON.stringify(axes.numbers)); }
    const n = axes.numbers;
    const customClosures: Record<CustomClosureLine, (h: { line: string; ref: string }) => boolean | null> = {
      'Gate capacity low': h => missingGateLanes.has(h.ref) || missing.includes('gate-capacity') ? null : true,
      'Organ tick stale': h => {
        const entry = periods[h.ref];
        if (entry && !isOperated(entry.graph)) return true;
        const stamp = statSync(join(root, h.ref), { throwIfNoEntry: false })?.mtimeMs;
        const period = entry?.minutes;
        return stamp && period ? now >= stamp && now - stamp <= period * multiple * minute : null;
      },
      'Fleet canary below target': () => n.canary_decided_open === 1 ? true : n.canary_pass_ratio === null ? null : n.canary_pass_ratio! >= p('canary_pass_ratio'),
      'Fleet placement below target': () => n.placed_per_30m === null ? null : n.placed_per_30m! >= p('placed_per_30m'),
      'Fleet wave paused': () => n.outcome_fail_ratio_1h === null ? null : n.outcome_fail_ratio_1h! <= p('outcome_fail_ratio_1h'),
      'Train wakes nobody': () => asides ? true : null, // the train has not said who waits: not healed, unknown
      'Stale cells awaiting dispatch': () => n.stale_owned_cells === null ? null : n.stale_owned_cells! <= p('stale_owned_cells'),
    };
    const healing = watchHeal(root, now, hits, h => {
      if (hits.has(h.line + ':' + h.ref)) return false;
      if (Object.hasOwn(customClosures, h.line)) return customClosures[h.line as CustomClosureLine](h);
      if (h.line === 'PR inventory below target' && n.open_prs !== 0 &&
          (n.open_prs_decrease_per_h === null || n.idle_2h_prs === null || n.new_untriaged_prs === null)) return null;
      if (h.line === 'Open PR growth' && decrease === null) return null;
      if (h.line === 'Main RED' && [...hits.values()].some(f => f.line === 'Main status stale' || f.line === 'Main RED')) return null;
      const unread = READS[h.line];
      if (!unread) return null;
      return unread.some(key => missing.includes(key)) ? null : true;
    }, io.door, timeout, io.surgery);
    for (const [k, h] of Object.entries(state.pending)) { state.sent.push(k); state.summary.push(h.line); }
    state.pending = {}; save();
    const pending = axes.pending + Object.keys(state.pending).length + Object.keys(state.urgent).length;
    const due = now - state.digestAt >= p('digest_min') * minute;
    if (due && send('notify', '--kind', 'op-report', `FED-AUDITOR · ${state.summary.length} recorded · ${hits.size} active · ${pending} pending · ${missing.length} unread · ${[...new Set(state.summary)].join(', ')}`)) {
      state.digestAt = now; state.summary = []; save();
    }
    // A watch that looked and healed but could not speak did its work: 83 of its 91 failures in the 24 h to 12-23 11:33 were this, and
    // the real deaths went unseen among them. It fails only when nobody has heard anything from it
    // for mute_min. A loop it wants to run and nobody registered is another matter: that fails at once.
    const letters = Object.keys(state.urgent).length + Number(due && state.digestAt !== now), mute = letters > 0;
    if (!mute) delete state.muteSince; else if (heard) state.muteSince = now; else state.muteSince ??= now;
    save();
    const muteMs = mute ? now - state.muteSince! : 0, mute_min = Math.floor(muteMs / minute), why = pending ? 'delivery pending' : 'digest not delivered';
    const numbers: Record<string, number | null> & { undelivered: number; mute_min: number } = { ...axes.numbers, ...(healing ?? undefined), undelivered: letters, mute_min };
    const result = { at: new Date(now).toISOString(), numbers, ...(mute ? { undelivered: `${why}${undelivered}` } : {}), active: [...hits.keys()], missing, pending };
    appendJsonl(join(home, 'ticks.jsonl'), result);
    return { outcome: axes.pending || muteMs >= p('mute_min') * minute ? 'fail' : 'ok', reason: mute || pending ? `WATCH ${why} for ${mute_min} min${undelivered}` : undefined, result };
  } finally { lock.release(); }
}

/** Live gate capacity reader for WATCH: returns null when the host tag schema or world ledger is unreadable,
 *  so an unreadable capacity source never reads as 0 eligible hosts or closes an open Gate capacity low episode. */
export function readLiveGateHosts(now: number): (lane: string) => string[] | null {
  const { resourceFacts, tryHostTagSchema } = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
  if (!tryHostTagSchema()) return () => null;
  const facts = resourceFacts({ now: new Date(now) });
  if (!facts.sources.includes('ledger')) return () => null;
  const { liveLaneHosts } = require('../stage-slots/live.js') as typeof import('../stage-slots/live.js');
  const { deskRegistryHosts } = require('../gate-desk/live.js') as typeof import('../gate-desk/live.js');
  const registry = deskRegistryHosts(now);
  return lane => liveLaneHosts(lane, now).filter(h => h.ok).map(h => h.host).filter(h => registry.has(h));
}

if (import.meta.main) {
  const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
  const { DecisionLedger } = await import('../../decisions/decision-ledger.js');
  const root = effectiveInstanceRoot(), now = Date.now(), cwd = liveTrainRepo();
  const snapshot = readOpenPrSnapshotFile(root, { cwd, slug: null });
  const { createHash } = await import('node:crypto');
  const { openMsgStore } = await import('../../msg/msg-store.js');
  const { appendOnce } = await import('../../msg/append-once.js');
  const { liveSurgery } = await import('./surgery-live.js');
  const surgery = liveSurgery(root, watchHealPolicy(), 'OP');
  const result = catchTick(root, now, {
    surgery,
    git: gitAt(cwd), door: await installedRunner(),
    post: body => {
      const store = openMsgStore(join(root, 'msg/messages.db'));
      try { appendOnce(store, `watch-says:${now}:${createHash('sha256').update(body).digest('hex')}`, () => ({ from: 'FED-AUDITOR', to: 'DIRECTOR', kind: 'report', body })); }
      finally { store.close(); }
    },
    snapshot: snapshot && !snapshot.skipped?.length ? { at: snapshot.fetchedAt, count: snapshot.prs.length, prs: snapshot.prs } : null,
    hosts: readLiveGateHosts(now),
    decisions: new DecisionLedger({ stateDir: root }).list({ status: 'open' }),
  });
  const refused = await surgery.settled();
  settleCuts(root, now, refused);
  console.log(JSON.stringify(refused.length ? { ...result, refused } : result));
}
