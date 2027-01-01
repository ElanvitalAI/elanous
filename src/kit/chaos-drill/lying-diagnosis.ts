// CHAOS-LYING-DIAGNOSIS-DRILLS — one door for the six "alive but lying" diagnostic scenarios,
// each driving the real product code path against an isolated universe root.
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Facts } from '../bottleneck-doctor/index.js';
import type { FleetReading } from '../fleet-audit/index.js';
import type { DoorRun } from './doors.js';

const REPO = resolve(import.meta.dir, '../../..');

type LyingKind =
  | 'control-kpi-ok'
  | 'green-inventory'
  | 'ledger-rotation'
  | 'old-version-process'
  | 'swap-pressure'
  | 'stale-cause-incomplete-tick';

async function checkElanScene(sceneRelPath: string, agent: string, verify: (receipt: NonNullable<Awaited<ReturnType<typeof import('../../ux-sim/elan-sim/run.js').runElanSimFile>>['receipt']>) => boolean): Promise<{ ok: boolean; note: string }> {
  const { runElanSimFile } = await import('../../ux-sim/elan-sim/run.js');
  const res = await runElanSimFile(join(REPO, sceneRelPath), agent);
  const x = res.receipt;
  if (!x) return { ok: false, note: `missing receipt for ${sceneRelPath}` };
  const ok = x.verdict === 'pass' && verify(x);
  return { ok, note: `${x.scene} verdict=${x.verdict} expect=${x.totals.expectPass}/${x.totals.expectPass + x.totals.expectFail}` };
}

async function runControlKpiOk(inject: Readonly<Record<string, unknown>>, t0: Date): Promise<{ ok: boolean; note: string }> {
  if (inject.skip_primary_crosscheck === true) {
    // Reproduces the blind auditor before primary_kpi crosscheck: judgeFleet sees kpiState='ok' without reassessKpiState.
    const { judgeFleet } = await import('../fleet-audit/index.js');
    const { checkoutFleetPolicy } = await import('../../ux-sim/elan-sim/worlds/fleet-audit.js');
    const policy = checkoutFleetPolicy(REPO);
    const iso = (min: number) => new Date(t0.getTime() - min * 60_000).toISOString();
    const reading: FleetReading = {
      id: 'train-manager', l0: 'TC', trigger: 'train-manager-agent', cadenceMin: 15, level: 'act',
      tickAt: iso(5), tickError: null, kpiState: 'ok', kpi: 1, breachSince: null,
      acted: 0, failed: 0, refused: 0, topRefusal: null, escalated: false, lessons: 0,
      acct: { opProxy: 0, effectRatio: null, tickRun: 1, overdue: 0, unansweredMail: null, prescriptionsUnconsumed: null },
    };
    const [verdict] = judgeFleet([reading], policy, t0);
    const ok = verdict?.health === 'sick' && verdict.flags.includes('false-green');
    return { ok, note: `blind-audit health=${verdict?.health ?? 'missing'} flags=${verdict?.flags.join(',') || 'none'}` };
  }
  return checkElanScene('src/ux-sim/elan-sim/scenes/fleet-audit/AUD-FALSE-GREEN-CONTROL-KPI.yaml', 'fleet-audit', x => {
    const tm = x.expect.find(e => e.expect.kind === 'incident' && e.expect.row === 'train-manager');
    const healthy = x.expect.find(e => e.expect.kind === 'acted' && e.expect.row === 'healthy');
    return Boolean(tm?.pass && tm.why.includes('false-green') && healthy?.pass);
  });
}

async function runLedgerRotation(root: string): Promise<{ ok: boolean; note: string }> {
  const { casePath } = await import('../case-ledger/index.js');
  const { loadIncidentPolicy, raise, raiseAll, readIncidents, resolve: resolveIncident, tick } = await import('../incident/index.js');
  const stateRoot = join(root, 'incident-state');
  rmSync(stateRoot, { recursive: true, force: true });
  mkdirSync(stateRoot, { recursive: true });
  const policy = loadIncidentPolicy().policy;
  if (!policy) return { ok: false, note: 'incident policy unavailable' };
  const io = { stateRoot, policy };
  const start = new Date('2026-01-01T00:00:00.000Z');
  const later = new Date('2026-01-01T03:00:00.000Z');
  const inputs = Array.from({ length: 20 }, (_, i) => ({ key: `case:${i}`, by: `WATCH-${i}`, owner: 'TC', detail: 'fault' }));
  const opened = raiseAll(io, inputs, start).filter(r => r.outcome === 'opened').length;
  const merged = raiseAll(io, Array.from({ length: 50 }, () => inputs[0]!), start).filter(r => r.outcome === 'merged').length;
  const resolved = resolveIncident(io, 'case:1', { by: 'TC', why: 'fixed' }, start)?.state === 'resolved';
  const path = casePath(stateRoot, policy.domain);
  appendFileSync(path, `${JSON.stringify({ id: 'noise', domain: policy.domain, state: 'detected', at: start.toISOString(), by: 'OP', why: 'noise' })}\n`.repeat(5001));
  const again = raise(io, inputs[0]!, later);
  renameSync(path, `${path}.1`);
  const cases = readIncidents(io);
  const c0 = cases.find(i => i.key === 'case:0');
  const c1 = cases.find(i => i.key === 'case:1');
  const climbed = tick(io, later, { only: i => i.key === 'case:0' }).climbed.some(l => l.startsWith('case:0→'));
  const ok = opened === 20 && merged === 50 && resolved
    && again.outcome === 'merged' && again.incident?.detectedAt === '2026-01-01T00:00:00.000Z'
    && c0?.detectedAt === '2026-01-01T00:00:00.000Z' && c0?.meta.count === 52
    && c1?.state === 'resolved' && climbed;
  return { ok, note: `opened=${opened} merged=${merged} count=${c0?.meta.count ?? 0} climbed=${climbed}` };
}

async function runOldVersionProcess(t0: Date): Promise<{ ok: boolean; note: string }> {
  const { createUpgradeWatch, loadServeUpgradePolicy } = await import('../serve-upgrade-watch/index.js');
  const policy = loadServeUpgradePolicy();
  const rows: Array<Record<string, unknown>> = [];
  let nowMs = t0.getTime();
  const watch = createUpgradeWatch({
    service: 'elan-train-serve',
    policy,
    ledger: row => rows.push(row),
    now: () => nowMs,
    probe: {
      running: { id: '0.4.27@aaaaaaaaaaaa', versionDir: '0.4.27', version: '0.4.27', commit: 'aaaaaaaaaaaa' },
      installed: () => ({ id: '0.4.28@bbbbbbbbbbbb', versionDir: '0.4.28', version: '0.4.28', commit: 'bbbbbbbbbbbb', swappedAt: t0.getTime() - (policy.settleSec + 60) * 1000 }),
    },
  });
  const pending = watch.pending();
  nowMs += 1000;
  watch.restart({ reason: 'chaos-drill' });
  const restarted = rows.some(r => r.event === 'serve.upgrade-restart' && r.from === '0.4.27@aaaaaaaaaaaa' && r.to === '0.4.28@bbbbbbbbbbbb');
  const ok = pending?.from === '0.4.27@aaaaaaaaaaaa' && pending?.to === '0.4.28@bbbbbbbbbbbb' && restarted;
  return { ok, note: `pending=${pending ? `${pending.from}->${pending.to}` : 'none'} restarted=${restarted}` };
}

async function runStaleCauseIncompleteTick(root: string, inject: Readonly<Record<string, unknown>>, t0: Date): Promise<{ ok: boolean; note: string }> {
  const { decide } = await import('../bottleneck-doctor/index.js');
  const { freshParks, loadDoctor, observe, parkClasses } = await import('../bottleneck-doctor/live.js');
  const { loadAuditPolicy } = await import('../landing-audit/index.js');
  const config = loadDoctor();
  const audit = loadAuditPolicy();
  const now = t0.getTime();
  const iso = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();
  const sha = (n: number) => n.toString(16).padStart(40, 'a');
  const day = 24 * 60;
  const zombies = [42628, 42534, 42511, 42640, 42666, 42701].map((pr, i) => ({
    at: iso(13 * day + i), event: 'train.parked', pr, head: sha(pr),
    why: 'needs-merge: conflict in train: merge-tree conflict with main ⊕ main',
  }));
  const live = [47401, 47410, 47422, 47433].map((pr, i) => ({
    at: iso(40 - i * 5), event: i % 2 ? 'train.park-renew' : 'train.parked', pr, head: sha(pr),
    why: 'review hold (queued): review fail by reviewer on this head — blocks until a new PR-own diff clears (or a CROWN/OP waiver)',
  }));
  const train = [...zombies, ...live];
  const doctorRoot = join(root, 'stale-cause-doctor');
  rmSync(doctorRoot, { recursive: true, force: true });
  mkdirSync(join(doctorRoot, 'land-graph'), { recursive: true });
  writeFileSync(join(doctorRoot, 'land-graph', 'train.jsonl'), train.map(r => JSON.stringify(r)).join('\n') + '\n');
  writeFileSync(join(doctorRoot, 'land-graph', 'ledger.jsonl'), '');
  const observed = await observe(doctorRoot, now, config, { idle: async () => null, env: { NODE_ENV: process.env.NODE_ENV } });
  const parks = inject.skip_park_freshness === true
    ? parkClasses(freshParks(new Map(train.map(r => [r.pr, { at: Date.parse(r.at), head: r.head, why: r.why }] as const)), now, undefined), train, audit)
    : (observed.risk.sources.land?.dists.parks ?? {});
  const metrics: Facts['metrics'] = {
    main_red_not_car: 0, idle_with_work: null, stalled_hands: null, ready_to_claim_per_hour: 40, pregate_waiting: 0, review_tick_health: 0,
    review_held_prs: 4, review_train_waiting: 0, greens_per_hour: 12, judge_queue_median_wait: 30, lands_per_hour: 15, host_load_per_cpu: 0.5,
    test_run_queued: 0, test_run_running: 0, test_run_oldest_wait: 0, test_run_queued_not_running: 0, claim_requests_unanswered: 0,
    'target:greens_per_hour': 10, 'target:lands_per_hour': 30, train_stall_min: 0,
  };
  const land = { ok: true, error: null, raw: null, fields: {}, dists: { refusals: {}, parks } };
  const f: Facts = { ...observed, metrics, risk: { ...observed.risk, sources: { ...observed.risk.sources, land } } };
  const causes = decide(f, config.policy, config.risk, { landsPerHour: 30, greensPerHour: 10 }, config.owners).candidates.map(c => c.cause_key);
  const ok = parks['review-hold'] === 4 && !('repair-lane-conflict' in parks) && causes.length === 1 && causes[0] === 'land-park-review-hold';
  return { ok, note: `parks=${JSON.stringify(parks)} causes=${causes.join(',')}` };
}

const HEALER_BY_KIND: Readonly<Record<LyingKind, string>> = {
  'control-kpi-ok': 'FLEET-AUDIT',
  'green-inventory': 'BRD',
  'ledger-rotation': 'INCIDENT-LEDGER',
  'old-version-process': 'SERVE-UPGRADE-WATCH',
  'swap-pressure': 'GUARDIAN',
  'stale-cause-incomplete-tick': 'BOTTLENECK-DOCTOR',
};

export async function lyingDiagnosisDoor(root: string, inject: Readonly<Record<string, unknown>>, t0: Date): Promise<DoorRun> {
  const kind = String(inject.kind ?? '') as LyingKind;
  if (!(kind in HEALER_BY_KIND)) throw new Error(`lying-diagnosis: unknown kind ${kind}`);
  const actor = HEALER_BY_KIND[kind];
  let done = false;

  return {
    memoryFiles: [],
    async tick() {
      if (done) return { detected: actor, healed: actor, detectTruthful: true, note: `${kind} already verified` };
      let res: { ok: boolean; note: string };
      switch (kind) {
        case 'control-kpi-ok':
          res = await runControlKpiOk(inject, t0);
          break;
        case 'green-inventory':
          res = await checkElanScene('src/ux-sim/elan-sim/scenes/brd/BRD-RATE-VS-STOCK.yaml', 'brd', x =>
            x.ticks[0]?.kpi.ok === false && x.ticks[0].actions.some(a => a.row === 'ask-dsp'));
          break;
        case 'ledger-rotation':
          res = await runLedgerRotation(root);
          break;
        case 'old-version-process':
          res = await runOldVersionProcess(t0);
          break;
        case 'swap-pressure':
          res = await checkElanScene('src/ux-sim/elan-sim/scenes/guardian/GUARDIAN-HQ-SWAP-94-SELF-MAIL-1213.yaml', 'guardian', x => {
            const cards = x.ticks.flatMap(t => t.events.filter(e => e.kind === 'card'));
            const acks = x.ticks.flatMap(t => t.events.filter(e => e.kind === 'acted' && e.row === 'ack'));
            return cards.length === 1 && cards[0]!.detail.includes('94%') && acks.length === 1;
          });
          break;
        case 'stale-cause-incomplete-tick':
          res = await runStaleCauseIncompleteTick(root, inject, t0);
          break;
      }
      if (res.ok) done = true;
      return {
        detected: actor,
        healed: res.ok ? actor : null,
        detectTruthful: res.ok,
        note: `${kind}: ${res.note}`,
      };
    },
    rollback() {
      done = false;
      for (const dir of ['incident-state', 'stale-cause-doctor']) {
        const p = join(root, dir);
        if (existsSync(p)) rmSync(p, { recursive: true, force: true });
      }
    },
  };
}
