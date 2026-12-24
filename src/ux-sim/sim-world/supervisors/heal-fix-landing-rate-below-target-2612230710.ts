import { mkdtempSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { shardHealth } from '../../../land-graph/train/shard-health.js';
import { hostObservation } from '../../../kit/host-liveness/observations.js';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { emptyTrainResult, runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { replay } from './heal-fix-unmeasured-train-checks-2612222357.js';

export async function replayUnreadHold(mode: 'reject' | 'hang' | 'empty' = 'reject') {
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  if (mode === 'hang') policy.intake.stallSec = 0.2;
  policy.train.maxCars = 2;
  policy.intake.workers = 1;
  let time = 0, first = true;
  let lines: QueueLine[] = [{ pr: 101, note: '' }, { pr: 102, note: '' }];
  const events: Record<string, unknown>[] = [], landed: number[] = [];
  const car = (pr: number): Car => ({ pr, head: String(pr).padStart(40, 'a'), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true });
  await serveQueue({
    now: () => time, ledger: e => events.push({ ...e, time }), workers: () => 1, onStall: () => {},
    queue: { read: () => lines, take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: back => { lines.push(...back); }, settle: (prs, back, allowed) => { if (!allowed()) return false; lines = [...lines.filter(l => !prs.includes(l.pr)), ...back]; return true; } },
    resolve: async prs => { if (!first && prs.includes(101)) { if (mode === 'hang') return await new Promise<never>(() => {}); if (mode === 'empty') return { cars: [], skipped: [] }; throw new Error('PR 101 unreadable'); } return { cars: prs.map(car), skipped: [] }; },
    runTrain: async cars => {
      const r = emptyTrainResult(); r.status = 'done';
      if (first) { first = false; r.sentBack.push(...cars.map(c => ({ pr: c.pr, why: 'temporary check hold', park: { head: c.head, backoff: true } }))); }
      else { landed.push(...cars.map(c => c.pr)); r.landed.push(...cars.map(c => ({ pr: c.pr, head: c.head, train: 1 }))); }
      return r;
    },
    wait: async () => { time += 10_000; await new Promise<void>(r => setImmediate(r)); },
    stop: () => (landed.includes(102) && events.some(e => e.event === 'train.unpark' && e.pr === 101)) || time >= 1_300_000,
  }, policy);
  return { events, landed };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-LANDING-RATE-BELOW-TARGET-2612230710',
  title: 'Landing rate warning and isolated retry',
  async run(ctx) {
    const root = ctx.universeRoot, now = Date.UTC(2026, 11, 23, 7, 10);
    const head = '2bb2f6c7200f2945bee41bb7658d12ad11fb3f95';
    const stamp = (path: string, data: object) => {
      const file = join(root, path);
      writeJsonAtomic(file, data);
      utimesSync(file, new Date(now), new Date(now));
    };
    stamp('land-rail/main-status.json', { head, status: 'green', checkedAt: new Date(now).toISOString() });
    stamp('loop-agents/heal/last-tick.json', { at: new Date(now).toISOString() });
    for (const path of ['elan/organs/op/landing-audit.jsonl', 'elan/organs/op/ceo-ticks.jsonl', 'elan/organs/pipeline-council/ticks.jsonl', 'elan/organs/capacity-council/ticks.jsonl', 'stage-meter/last-tick.json', 'loop-agents/steward-mail/last-tick.json']) stamp(path, {});
    const wakes: string[] = [];
    const gitCalls: string[][] = [];
    const watch = catchTick(root, now, {
      surgery: { wake: graph => { wakes.push(graph); return true; }, value: () => true, repair: cell => cell.id },
      decisions: [], snapshot: { at: now, count: 0 }, hosts: () => ['host-a', 'host-b'],
      git: args => { gitCalls.push([...args]); return { status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '24' }; },
      door: () => ({ rc: 0, out: '' }),
    });
    if (!gitCalls.some(a => JSON.stringify(a) === JSON.stringify(['rev-list', '--first-parent', '--count', '--since=2026-12-23T06:40:00.000Z', '2bb2f6c7200f2945bee41bb7658d12ad11fb3f95']))) return simWorldFailure(JSON.stringify(gitCalls), 'first-parent count for evidence head over 30 minutes');
    if (!watch.result.active.includes('Landing rate below target:main')) return simWorldFailure(JSON.stringify(watch.result.active), '24/30m warning remains visible');
    const heal = JSON.parse(readFileSync(join(root, 'loop-agents/fed-auditor/catch/heal.json'), 'utf8'));
    const finding = heal.episodes['Landing rate below target:main'];
    if (finding?.evidence !== '2bb2f6c7200f2945bee41bb7658d12ad11fb3f95 first-parent count=24/30m') return simWorldFailure(JSON.stringify(finding), 'WATCH records the evidence head and 24 first-parent lands in 30 minutes');
    if (!wakes.includes('land-graph')) return simWorldFailure(JSON.stringify(wakes), 'WATCH wakes land-graph');
    const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    const car = (pr: number): Car => ({ pr, head: pr.toString(16).padStart(40, '0'), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'green', reviewCleared: true });
    const ports: TrainPorts = {
      now: () => now, main: async () => head,
      build: async (_main, cars) => ({ commit: 'b'.repeat(40), merged: [...cars], conflicts: [] }),
      check: async () => ({ verdict: 'green', detail: 'green' }),
      land: async () => ({ landed: false, held: true, stopTrain: true, detail: 'held: PR-specific hold' }),
      ledger: () => {},
    };
    const result = await runLandTrain([car(101), car(102), car(103)], ports, policy, { root });
    const parked = result.sentBack.filter(s => !!s.park).map(s => s.pr);
    const released = result.sentBack.filter(s => !s.park).map(s => s.pr);
    if (JSON.stringify(parked) !== '[101]' || JSON.stringify(released) !== '[102,103]') return simWorldFailure(JSON.stringify({ parked, released }), 'only failing PR held; others returned to line');
    const service = await replay(join(root, 'train-service'));
    if (JSON.stringify(service.landed) !== '[46956]') return simWorldFailure(JSON.stringify(service.landed), 'other PR lands while failing check waits');
    const park = service.events.find(e => e.event === 'train.parked' && e.pr === 46955);
    const wake = service.events.find(e => e.event === 'train.unpark' && e.pr === 46955 && e.why === 'cheap-check wait expired');
    if (!park || !wake || Date.parse(String(park.until)) - Number(park.time) !== 600_000 || Number(wake.time) - Number(park.time) !== 600_000) return simWorldFailure(JSON.stringify({ park, wake }), 'failing check hold expires automatically in ten minutes');
    if (JSON.stringify(service.landed) !== '[46956]' || !park || !wake || Number(wake.time) - Number(park.time) !== 600_000 || service.elapsed !== 630_000) return simWorldFailure(JSON.stringify(service), 'healthy PR lands and failing hold expires without a manual release');
    const retry = service.events.find(e => e.event === 'train.check' && e.verdict === 'unmeasured' && Number(e.time) >= Number(wake.time));
    if (JSON.stringify(retry?.cars) !== '[46955]') return simWorldFailure(JSON.stringify(retry), 'expired failing check is retried, not passed');
    const unread = await replayUnreadHold();
    if (JSON.stringify(unread.landed) !== '[102]') return simWorldFailure(JSON.stringify(unread.landed), 'other expired hold retries despite unreadable PR');
    if (!unread.events.some(e => e.event === 'train.unpark-error' && e.pr === 101) || !unread.events.some(e => e.event === 'train.unpark' && e.pr === 101 && e.why === 'expired; read unknown')) return simWorldFailure(JSON.stringify(unread.events), 'unreadable PR hold expires with warning');
    const unreadPark = unread.events.find(e => e.event === 'train.parked' && e.pr === 101);
    const unreadWake = unread.events.find(e => e.event === 'train.unpark' && e.pr === 101 && e.why === 'expired; read unknown');
    if (!unreadPark || !unreadWake || Date.parse(String(unreadPark.until)) - Number(unreadPark.time) !== 600_000 || Number(unreadWake.time) - Number(unreadPark.time) !== 600_000) return simWorldFailure(JSON.stringify({ unreadPark, unreadWake }), 'unreadable PR hold expires at ten minutes');
    if (!unread.events.some(e => e.event === 'train.unpark' && e.pr === 102)) return simWorldFailure(JSON.stringify(unread.events), 'other hold expires automatically');
    const empty = await replayUnreadHold('empty');
    if (JSON.stringify(empty.landed) !== '[102]' || !empty.events.some(e => e.event === 'train.unpark-error' && e.pr === 101 && e.error === 'resolver returned no result for PR')) return simWorldFailure(JSON.stringify(empty), 'empty read remains unknown and does not block another PR');
    const hung = await replayUnreadHold('hang');
    if (JSON.stringify(hung.landed) !== '[102]') return simWorldFailure(JSON.stringify(hung.landed), 'other expired hold retries despite hung PR');
    if (!hung.events.some(e => e.event === 'train.unpark-error' && e.pr === 101 && String(e.error).includes('timed out')) || !hung.events.some(e => e.event === 'train.unpark' && e.pr === 101 && e.why === 'expired; read unknown')) return simWorldFailure(JSON.stringify(hung.events), 'hung PR hold expires with timeout warning');
    // Drive actual shard placement and health folding with fake worker and observation-ledger devices.
    const hostRoot = mkdtempSync(join(root, 'host-isolation-'));
    try {
      let clock = now, failed = false;
      const observations: ReturnType<typeof hostObservation>[] = [];
      const health = {
        blocked: () => new Set([...shardHealth(observations, clock, { after: 1, windowMin: 1 })].filter(([, state]) => state.until).map(([host]) => host)),
        fail: (host: string, shard: string, detail: string) => {
          observations.push(hostObservation({ host, at: new Date(clock).toISOString(), signal: 'train-shard', source: 'train:quarantine', ok: false, detail: `${shard}: ${detail}` }));
          writeJsonAtomic(join(hostRoot, 'host-observations.json'), observations);
        },
      };
      const calls: string[] = [], shardEvents: Record<string, unknown>[] = [];
      const hostPolicy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
      hostPolicy.check.shards = ['tsc'];
      const check = createTrainCheck({ now: () => clock, ledger: e => shardEvents.push(e), check: async () => ({ verdict: 'unmeasured', detail: 'unexpected combined check' }),
        shards: { health, pool: async () => [{ host: 'bad-host', spot: false }, { host: 'good-host', spot: false }],
          run: async (_kind, host) => { calls.push(host.host); if (host.host === 'bad-host' && !failed) { failed = true; return { verdict: 'unmeasured', infra: true, detail: 'ssh timeout' }; } return { verdict: 'green', detail: 'check passed' }; } },
      }, hostPolicy);
      const first = await check('job-1', head, [car(201)], false);
      if (!health.blocked().has('bad-host') || health.blocked().has('good-host')) return simWorldFailure(JSON.stringify([...health.blocked()]), 'only failed host is held');
      const second = await check('job-2', head, [car(202)], false);
      if (second.verdict !== 'green' || calls.at(-1) !== 'good-host') return simWorldFailure(JSON.stringify({ first, second, calls }), 'another job continues on healthy host');
      if (!shardEvents.some(e => e.event === 'train.shard' && e.host === 'bad-host' && e.verdict === 'unmeasured')) return simWorldFailure(JSON.stringify(shardEvents), 'failed host warning remains visible');
      clock += 60_000;
      if (health.blocked().has('bad-host')) return simWorldFailure(JSON.stringify([...health.blocked()]), 'failed host hold expires automatically');
      const third = await check('job-3', head, [car(203)], false);
      if (third.verdict !== 'green' || calls.at(-1) !== 'bad-host') return simWorldFailure(JSON.stringify({ third, calls }), 'expired host is automatically eligible again');
    } finally { rmSync(hostRoot, { recursive: true, force: true }); }
    ctx.recorder.event('landing-rate-isolation', { warning: '24/30m', parked, released, landed: service.landed });
    return { ok: true };
  },
}];
