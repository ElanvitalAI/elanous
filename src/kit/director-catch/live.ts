// FED-AUDITOR owns observation. RECOVERY gets stable fingerprints and changing evidence separately.
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { landTrainQueuePath, parseQueue, isRepairParkedNote } from '../../land-graph/train/queue.js';
import { mainStatus } from '../../land-graph/train/main-status.js';
import { opsNumber, policiesDir } from '../ops-values/reader.js';
import { appendJsonl, readJson, writeJsonAtomic } from '../homeostasis/ledger.js';
import { readTailRows } from '../pipeline-check/probes.js';
import { installedRunner, type ActRunner } from '../landing-audit/live.js';
import { acquireTickLock } from '../tick-lock/index.js';
import { liveTrainRepo } from '../host-paths/live.js';
import { readOpenPrSnapshotFile } from '../gh-governor/open-pr-snapshot.js';

import { observeAxes, type Inventory } from './axes.js';

const minute = 60_000;
const yaml = (file: string) => parse(readFileSync(join(policiesDir(), file + '.yaml'), 'utf8'));
type Sample = { at: number; count: number };
type Hit = { line: string; ref: string; evidence: string };
type State = {
  started: number; samples: Sample[]; sent: string[]; alerts: string[]; digestAt: number; summary: string[];
  pending: Record<string, Hit>; urgent: Record<string, string>;
};
type Ports = {
  git: GitRun; door: ActRunner; snapshot: (Sample & { prs?: Inventory }) | null; hosts(lane: string): string[];
  decisions: { id: string; category: string; refs?: string[] }[];
};

function organPeriods(): Record<string, number> {
  const periods: Record<string, number> = {};
  for (const id of ['op-landing-auditor', 'op-ceo-tick', 'pipeline-council', 'capacity-council', 'stage-meter']) {
    const { goal, trigger } = yaml('../triggers/' + id).loop;
    const step = /^(?:\*\/(\d+)|\d+) \* \* \* \*$/.exec(trigger.cron);
    if (!step) throw Error('Unknown organ period ' + id);
    periods[goal.path.replace('{stateRoot}/', '')] = Number(step[1] ?? 60);
  }
  for (const id of ['steward-mail']) {
    const agent = yaml('../loop-agents/' + id + '/agent');
    periods[`loop-agents/${id}/last-tick.json`] = agent.policies?.heartbeat_every_min ?? Number(agent.wake.trigger.cron.split(' ')[0].slice(2));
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
    const hit = (line: string, ref: string, evidence: string) =>
      hits.set(line + ':' + ref, { line, ref, evidence });
    const age = (r: Record<string, unknown>) => (now - Date.parse(String(r.at))) / minute;
    const tail = (path: string) => existsSync(path) ? readTailRows(path, p('tail_bytes')).filter(r => !r.synthetic && age(r) >= 0) : [];
    const train = join(root, 'land-graph/train.jsonl');
    const rows = tail(train);
    const queue = landTrainQueuePath(root);
    const waiting = existsSync(queue) ? parseQueue(readFileSync(queue, 'utf8')).filter(q => !isRepairParkedNote(q.note) && !q.note.includes('reboard-wait:')) : [];
    const green = new Set<number>();
    const stall = p('stall_min'), receipt = p('receipt_min'), checks = p('checks_min'), hostWindow = p('host_min');
    const requests = new Map<string, number>();
    const votes = new Map<string, { refs: string[]; hosts: Map<string, string> }>();
    const batchLimit = p('batch');
    let landed = false, total = 0, unknown = 0;
    for (const r of rows) {
      const mins = age(r), pr = Number(r.pr);
      if (r.event === 'train.green-intake') green.add(pr);
      if (r.event === 'train.landed' || r.event === 'train.landed-by-other') green.delete(pr);
      if (r.event === 'train.landed' && mins <= stall) landed = true;
      if (r.event === 'train.receipt-regate' && r.action === 'requested' && mins <= receipt && pr && r.head) {
        const key = pr + '@' + (r.from ?? r.head);
        requests.set(key, (requests.get(key) ?? 0) + 1);
      }
      if (r.event === 'train.check' && mins <= checks && ['red', 'green', 'unmeasured'].includes(String(r.verdict))) {
        total++;
        if (r.verdict === 'unmeasured') unknown++;
      }
      if (r.event === 'train.serve-done' && mins <= checks && Array.isArray(r.requeued)) {
        const groups = Array.isArray(r.requeueGroups) ? r.requeueGroups : [r.requeued];
        for (const cars of groups) if (Array.isArray(cars) && new Set(cars).size > batchLimit)
          hit('Batch requeue', String(r.run ?? r.at) + '/' + cars[0], train + ' cars=' + cars.join(','));
      }
      if (r.event === 'train.shard-attempt' && mins <= hostWindow && typeof r.host === 'string' && (r.verdict === 'red' || r.verdict === 'green')) {
        // The train records one verdict for the entire sorted carsKey. A split retry tests different code.
        const key = JSON.stringify([r.shard, r.carsKey]);
        let batch = votes.get(key);
        if (!batch) {
          let cars;
          try { cars = JSON.parse(String(r.carsKey)); } catch { continue; }
          if (!Array.isArray(cars)) continue;
          const refs = cars.filter(car => Array.isArray(car) && car[0] && car[1])
            .map(car => car[0] + '@' + car[1] + '/' + r.shard);
          batch = { refs, hosts: new Map() };
          votes.set(key, batch);
        }
        batch.hosts.set(r.host, r.verdict);
      }
    }
    if (!landed && existsSync(train) && waiting.some(q => green.has(q.pr) || q.note.includes('green-intake')))
      hit('Train stalled', 'land', train + ' no landings in ' + stall + 'm');
    const limit = p('requests');
    for (const [key, n] of requests) if (n > limit) hit('Receipt regate spike', key, train + ' requests=' + n);
    if (total && unknown * 100 > total * p('unmeasured_pct')) hit('Unmeasured train checks', 'land', train + ' ' + unknown + '/' + total);
    for (const { refs, hosts } of votes.values()) if (new Set(hosts.values()).size > 1)
      for (const ref of refs) hit('Host environment suspected', ref, train + ' ' + JSON.stringify([...hosts]));

    const head = io.git(['rev-parse', '--verify', 'origin/main']);
    const sha = head.stdout.trim(), window = p('rate_min');
    const missing: string[] = [];
    if (!existsSync(train)) missing.push('train');
    if (!existsSync(queue)) missing.push('queue');
    if (head.status === 0 && sha) {
      const count = io.git(['rev-list', '--first-parent', '--count', '--since=' + new Date(now - window * minute).toISOString(), sha]);
      if (count.status !== 0 || !/^\d+$/.test(count.stdout.trim())) missing.push('git count');
      else if (Number(count.stdout) * 60 < window * opsNumber('throughput-targets.yaml#targets.lands_per_hour', root))
        hit('Landing rate below target', 'main', sha + ' first-parent count=' + count.stdout.trim() + '/' + window + 'm');
      const { stale, row } = mainStatus(root, new Date(now), sha);
      if (stale) hit('Main status stale', 'main', sha + ' checked=' + row?.checkedAt + ' head=' + row?.head);
      else if (row?.status === 'red') {
        hit('Main RED', sha, 'land-rail/main-status.json');
        alerts.set(sha, 'Main RED ' + sha);
      }
    } else missing.push('origin/main');
    const minHosts = p('eligible');
    for (const lane of yaml('director-catch').lanes) {
      const hosts = new Set(io.hosts(lane));
      if (hosts.size < minHosts) hit('Gate capacity low', lane, 'eligible=' + [...hosts].join(','));
    }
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
    for (const [path, minutes] of Object.entries(organPeriods())) {
      const stamp = statSync(join(root, path), { throwIfNoEntry: false })?.mtimeMs;
      if (!stamp) missing.push(path);
      if (now - (stamp ?? state.started) > minutes * multiple * minute)
        hit('Organ tick stale', path, stamp ? 'last=' + new Date(stamp).toISOString() : 'No tick since watcher start');
    }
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
    const send = (...args: string[]) => io.door(args, timeout).rc === 0;
    for (const [k, text] of Object.entries(state.urgent)) if (send('notify', '--kind', 'ops-alert', text)) {
      state.alerts.push(k); delete state.urgent[k]; save();
    }
    // Inbox kind loop routes to RUN-DOCTOR (RECOVERY in liaison-map), including host suspicions.
    for (const [k, h] of Object.entries(state.pending)) {
      if (!send('fail', 'submit', h.line, '--kind', h.ref === 'fleet-capacity' ? 'host' : 'loop', '--ref', h.ref, '--by', 'FED-AUDITOR', '--evidence', h.evidence)) continue;
      state.sent.push(k); state.summary.push(h.line); delete state.pending[k]; save();
    }
    const pending = axes.pending + Object.keys(state.pending).length + Object.keys(state.urgent).length;
    const due = now - state.digestAt >= p('digest_min') * minute;
    if (due && send('notify', '--kind', 'op-report', `FED-AUDITOR · ${state.summary.length} submitted · ${hits.size} active · ${pending} pending · ${missing.length} unread · ${[...new Set(state.summary)].join(', ')}`)) {
      state.digestAt = now; state.summary = []; save();
    }
    const result = { at: new Date(now).toISOString(), numbers: axes.numbers, active: [...hits.keys(), ...axes.active], missing, pending };
    appendJsonl(join(home, 'ticks.jsonl'), result);
    return { outcome: pending || (due && state.digestAt !== now) ? 'fail' : 'ok', result };
  } finally { lock.release(); }
}

if (import.meta.main) {
  const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
  const { DecisionLedger } = await import('../../decisions/decision-ledger.js');
  const { liveLaneHosts } = await import('../stage-slots/live.js');
  const { deskRegistryHosts } = await import('../gate-desk/live.js');
  const root = effectiveInstanceRoot(), now = Date.now(), cwd = liveTrainRepo();
  const snapshot = readOpenPrSnapshotFile(root, { cwd, slug: null });
  const registry = deskRegistryHosts(now);
  console.log(JSON.stringify(catchTick(root, now, {
    git: gitAt(cwd), door: await installedRunner(),
    snapshot: snapshot && !snapshot.skipped?.length ? { at: snapshot.fetchedAt, count: snapshot.prs.length, prs: snapshot.prs } : null,
    hosts: lane => liveLaneHosts(lane, now).filter(h => h.ok).map(h => h.host).filter(h => registry.has(h)),
    decisions: new DecisionLedger({ stateDir: root }).list({ status: 'open' }),
  })));
}
