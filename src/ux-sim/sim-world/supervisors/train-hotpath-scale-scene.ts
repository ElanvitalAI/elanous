// Production-scale train intake: exercise the actual receipt reader and queue against synthetic disks and PR facts.
import { join } from 'node:path';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { parseCanaryPack } from '../../../kit/canary/index.js';
import { readProbe, type CanaryDeps } from '../../../loop-agent/v3/canary-kind.js';
import { tickRailWatch } from '../../../land-graph/rail-watch.js';
import { tickRailStallIncident } from '../../../land-graph/train/rail-stall-incident.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { resolve } from 'node:path';
import { runPathRequiredScenesCli } from '../../../../scripts/ratchets/path-required-scenes.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { HOUR_MS } from '../../../kit/kpi/index.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-HOTPATH-SCALE-SCENE',
  title: 'Train intake at production receipt scale',
  async run(ctx) {
    const output: string[] = [];
    const io = { log: (line: string) => output.push(line), error: (line: string) => output.push(line) };
    const repo = resolve(import.meta.dir, '../../../..');
    const rc = runPathRequiredScenesCli(['--json', '--changed', 'src/land-graph/train/green-intake.ts'], repo, io);
    if (rc !== 0 || !(JSON.parse(output[0] ?? '{}') as { tests?: string[] }).tests?.includes('src/land-graph/train/green-orphan-lookback.sim.test.ts'))
      return simWorldFailure('hot-path pregate scene is not required', 'hot-path pregate scene is not required');
    const emptyRepo = join(ctx.universeRoot, 'missing-policy');
    mkdirSync(emptyRepo, { recursive: true });
    if (runPathRequiredScenesCli(['--json', '--changed', 'src/land-graph/train/green-intake.ts'], emptyRepo, io) !== 1)
      return simWorldFailure('missing policy was accepted', 'missing policy was accepted');
    const now = Date.UTC(2026, 11, 10, 11, 18);
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const windowMs = policy.train.receiptMaxAgeMin * 60_000;
    const lookbackMs = policy.intake.greenOrphanLookbackH! * HOUR_MS;
    const perSweep = policy.intake.greenOrphanPerSweep!;
    const tickMs = policy.intake.idleSec * 1000;
    if (!(lookbackMs > 0 && perSweep > 0 && tickMs > 0)) return simWorldFailure('policy missing', 'intake bounds must be positive');
    // Exercise the shared canary reader with a synthetic JSONL policy; this does not activate an incident.
    const canaryText = readFileSync(join(repo, 'graphs/policies/rail-canary.yaml'), 'utf8').replace(
      "read: { file: '{stateRoot}/land-graph/fired.json', json: { age_of: progressAt } }",
      "read: { file: '{stateRoot}/land-graph/train.jsonl', format: jsonl-last, json: { age_of: at } }");
    const probe = parseCanaryPack(canaryText).pack?.probes.find(p => p.id === 'land-tick-age');
    if (!probe) return simWorldFailure('canary policy invalid', 'canary policy invalid');
    const ledgerDir = join(ctx.universeRoot, 'state', 'land-graph');
    mkdirSync(ledgerDir, { recursive: true });
    writeFileSync(join(ledgerDir, 'train.jsonl'), `${JSON.stringify({ at: new Date(now - 60 * 60_000).toISOString() })}\n${JSON.stringify({ at: new Date(now - 16 * 60_000).toISOString() })}\n`);
    const canaryDeps = { vars: { stateRoot: join(ctx.universeRoot, 'state') }, readFile: (path: string) => {
      try { return { text: readFileSync(path, 'utf8'), mtimeMs: now }; } catch { return null; }
    } } as unknown as CanaryDeps;
    if (readProbe(probe, canaryDeps, new Date(now)).value !== 16)
      return simWorldFailure('last-row age not measured', 'last-row age not measured');
    writeFileSync(join(ledgerDir, 'fired.json'), JSON.stringify({ progressAt: new Date(now - 60_000).toISOString() }));
    const incidentRoot = join(ctx.universeRoot, 'state');
    const unmodifiedProbe = parseCanaryPack(readFileSync(join(repo, 'graphs/policies/rail-canary.yaml'), 'utf8')).pack?.probes.find(p => p.id === 'land-tick-age');
    if (!unmodifiedProbe) return simWorldFailure('unmodified canary policy invalid', 'unmodified canary policy invalid');
    const landAge = readProbe(unmodifiedProbe, canaryDeps, new Date(now)).value;
    if (landAge !== 1)
      return simWorldFailure(`expected fired.json land-tick-age 1 minute; observed ${String(landAge)}`, `expected fired.json land-tick-age 1 minute; observed ${String(landAge)}`);
    const stall = tickRailStallIncident(incidentRoot, new Date(now));
    if (stall.train !== 16)
      return simWorldFailure(`expected train.jsonl last-row age 16 minutes; observed ${String(stall.train)}`, `expected train.jsonl last-row age 16 minutes; observed ${String(stall.train)}`);
    if (stall.land !== 1)
      return simWorldFailure(`expected land-tick-age 1 minute; observed ${String(stall.land)}`, `expected land-tick-age 1 minute; observed ${String(stall.land)}`);
    const tick = () => tickRailWatch({ stateRoot: incidentRoot, now: () => new Date(now), installedSha: () => null,
      runSmokes: () => [], landedBetween: () => null, post: () => {}, recipients: [],
      landingStall: t => { tickRailStallIncident(incidentRoot, t); } });
    tick(); tick();
    const incidents = () => readIncidents({ stateRoot: incidentRoot, policy: loadIncidentPolicy().policy! });
    if (JSON.stringify(incidents().map(i => [i.key, i.meta.severity, i.owner])) !== JSON.stringify([['land-tick-age', 'P0', 'TRAIN-MANAGER']]))
      return simWorldFailure('stale train did not raise P0', 'stale train did not raise P0');
    writeFileSync(join(ledgerDir, 'train.jsonl'), JSON.stringify({ at: new Date(now - 60_000).toISOString() }) + '\n');
    writeFileSync(join(ledgerDir, 'fired.json'), JSON.stringify({ progressAt: new Date(now - 26 * 60_000).toISOString() }));
    tick();
    if (incidents().length !== 1) return simWorldFailure('stall signals did not merge', 'stall signals did not merge');
    const dir = join(ctx.universeRoot, 'GREEN');
    const head = (pr: number) => String(pr).padEnd(40, 'a');
    const put = (pr: number, at: number) => {
      const path = join(dir, `${pr}-${head(pr).slice(0, 12)}-msb1`);
      writePregateReceipt(path, { pr, head: head(pr), status: 'LIGHT_PASS_NOT_FULL_GATE' });
      utimesSync(join(path, 'receipt.json'), at / 1000, at / 1000);
    };
    for (let i = 0; i < 3000; i++) put(30000 + i, now - lookbackMs - HOUR_MS - i * 1000);
    for (let i = 0; i < 20; i++) put(45000 + i, now - windowMs - (i + 1) * 60_000);
    for (let i = 0; i < 3; i++) put(45500 + i, now - (i + 1) * 60_000);
    const queue = fileQueueStore(join(ctx.universeRoot, 'lane.queue'));
    const reads: number[][] = [];
    const intake = createGreenIntake({ dir, queue, facts: async prs => {
      reads.push([...prs]);
      return new Map(prs.map(pr => [pr, { head: head(pr), state: pr >= 45000 ? 'OPEN' : 'MERGED', draft: false, roundCap: false }]));
    }, readCurrent: pr => ({ head: head(pr), state: 'OPEN', draft: false }), now: () => now,
    ledger: () => {}, ledgerFile: join(ctx.universeRoot, 'train.jsonl') },
    { cap: policy.intake.greenReadmitCap!, tickMs, windowMs, orphanLookbackMs: lookbackMs, orphanPerSweep: perSweep });
    const start = performance.now();
    await intake.sweep();
    const elapsed = performance.now() - start;
    if (elapsed > tickMs || reads[0]?.length !== 3 + perSweep || reads[0]?.some(pr => pr < 45000))
      return simWorldFailure('scale intake', JSON.stringify({ elapsed, reads: reads[0]?.length }));
    for (let i = 0; i * perSweep < 20; i++) await intake.sweep();
    const boarded = queue.snapshot().split('\n').filter(Boolean).length;
    if (boarded !== 23) return simWorldFailure('lost receipts', String(boarded));
    ctx.recorder.event('train:scale-intake', { oldReceipts: 3000, boarded, elapsed });
    return { ok: true };
  },
}];
