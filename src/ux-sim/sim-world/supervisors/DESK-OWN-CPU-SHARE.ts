import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loopCronLogPath } from '../../../loops/loop-log.js';
import { tickLoadPolicy } from '../../../loops/tick-load.js';
import { spawnTick } from '../../../loops/tick-process.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

export interface OwnCpuShareSpec {
  readonly cell: string;
  readonly stageName: string;
  readonly maxChildren: number;
  readonly graphs: readonly string[];
  /** false: the share may also lend an ordinary slot */ readonly dedicated?: boolean;
  readonly liveMeasurementNote: string;
}

export async function proveOwnCpuShare(ctx: SimWorldScenarioContext, spec: OwnCpuShareSpec) {
  const root = mkdtempSync(join(ctx.universeRoot, `${spec.cell.toLowerCase()}-`));
  const dir = join(root, 'install');
  const stateRoot = join(root, 'state');
  mkdirSync(join(dir, 'bin'), { recursive: true });
  mkdirSync(stateRoot, { recursive: true });
  chmodSync(stateRoot, 0o700);

  const startsFile = join(root, 'starts.jsonl');
  const eventsFile = join(root, 'desk-events.jsonl');
  writeFileSync(
    join(dir, 'bin', 'elanous.mjs'),
    `import { appendFileSync } from 'node:fs';
const runId = process.argv.at(-1) ?? 'unknown';
const startedAt = performance.now();
appendFileSync(${JSON.stringify(startsFile)}, JSON.stringify({ argv: process.argv.slice(2), root: process.env.ELANOUS_STATE_DIR, runId }) + '\\n');
// Representative synthetic desk workload; dispatch and the process boundary remain real.
for (let item = 0; item < 24; item++) {
  let work = 0;
  for (let spin = 0; spin < 25_000; spin++) work = (work + spin + item) % 97;
  appendFileSync(${JSON.stringify(eventsFile)}, JSON.stringify({ runId, kind: 'desk-item', item, work, at: performance.now() }) + '\\n');
}
appendFileSync(${JSON.stringify(eventsFile)}, JSON.stringify({ runId, kind: 'desk-cycle-complete', at: performance.now(), startedAt }) + '\\n');
await Bun.sleep(250);\n`,
  );

  try {

  // C1 / U1: Shipped policy assigns ownCpuGroup to every graph in this share.
  const policy = tickLoadPolicy(undefined, { stateRoot });
  for (const graphId of spec.graphs) {
    const share = policy.stages.get(graphId);
    ctx.recorder.event('own-cpu-share.policy', { cell: spec.cell, graphId, share });
    if (!share || share.name !== spec.stageName || share.max !== spec.maxChildren || (share.dedicated === true) !== (spec.dedicated ?? true) || share.ownCpuGroup !== true) {
      return simWorldFailure(
        `${spec.cell} C1 failed: shipped policy for ${graphId} is ${JSON.stringify(share ?? null)}, expected { name: ${spec.stageName}, max: ${spec.maxChildren}, dedicated: ${spec.dedicated ?? true}, ownCpuGroup: true }`,
      );
    }
  }

  // External OS boundary: fake launchd on macOS.
  const jobs = new Map<string, { pid: number; done: boolean }>();
  const bootstrappedLabels: string[] = [];
  let refuseBootstrap = false;

  const said = (status: number | null, stdout = '', stderr = '') => ({ status, stdout, stderr });
  const launchctl = ([verb, target, file]: string[]) => {
    const label = target!.split('/').at(-1)!;
    if (verb === 'print') {
      const job = jobs.get(label);
      return !job
        ? said(113, '', 'Could not find service')
        : said(0, job.done ? '\tlast exit code = 0\n' : `\tpid = ${job.pid}\n`);
    }
    if (verb === 'bootout') {
      jobs.delete(label);
      return said(0);
    }
    if (refuseBootstrap) {
      return said(5, '', 'Bootstrap failed: 5: Input/output error');
    }
    const text = readFileSync(file!, 'utf8');
    const strings = (part: string) => [...part.matchAll(/<string>([^<]*)<\/string>/g)].map(m => m[1]!);
    const cmd = strings(/<key>ProgramArguments<\/key><array>(.*?)<\/array>/s.exec(text)![1]!);
    const env = Object.fromEntries([...text.matchAll(/<key>([A-Z_]+)<\/key><string>([^<]*)<\/string>/g)].map(m => [m[1]!, m[2]!])) as NodeJS.ProcessEnv;
    const child = spawn(cmd[0]!, cmd.slice(1), { env, detached: true, stdio: 'ignore' });
    const job = { pid: child.pid!, done: false };
    child.on('exit', () => { job.done = true; });
    const jobLabel = /<key>Label<\/key><string>([^<]*)/.exec(text)![1]!;
    jobs.set(jobLabel, job);
    bootstrappedLabels.push(jobLabel);
    return said(0);
  };

  // U1: Shipped spawnTick path launches each graph in its own launchd job.
  for (let i = 0; i < spec.graphs.length; i++) {
    const graphId = spec.graphs[i]!;
    const ownGroup = policy.stages.get(graphId)?.ownCpuGroup ? graphId : undefined;
    const launched = await spawnTick(dir, stateRoot, ['run-launch', `r-${i}`], ownGroup, {
      platform: 'darwin',
      launchctl,
      sleep: () => Bun.sleep(1),
    });
    ctx.recorder.event('own-cpu-share.launch', { cell: spec.cell, graphId, ownGroup, pid: launched.pid, labels: [...bootstrappedLabels] });
    if (!bootstrappedLabels.some(l => l.includes(`ai.elanous.tick.${graphId}.`))) {
      return simWorldFailure(`${spec.cell} U1 failed: ${graphId} was not bootstrapped into its own launchd job`);
    }
  }

  // E1: When launchd refuses the job (or own CPU group is unavailable), spawnTick still runs the round once via ordinary spawn and logs why.
  await Bun.sleep(350);
  refuseBootstrap = true;
  const fallbackGraph = spec.graphs[0]!;
  await spawnTick(dir, stateRoot, ['run-launch', 'r-fallback'], policy.stages.get(fallbackGraph)?.ownCpuGroup ? fallbackGraph : undefined, {
    platform: 'darwin',
    launchctl,
    sleep: () => Bun.sleep(1),
  });
  await Bun.sleep(450);

  const started = existsSync(startsFile)
    ? readFileSync(startsFile, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { argv: string[] })
    : [];
  const logPath = loopCronLogPath('graph-trigger-tick', stateRoot);
  const logText = existsSync(logPath) ? readFileSync(logPath, 'utf8') : '';
  ctx.recorder.event('own-cpu-share.fallback', { cell: spec.cell, startedCount: started.length, hasLog: logText.includes('launchd refused the job') });
  if (started.length !== spec.graphs.length + 1) {
    return simWorldFailure(`${spec.cell} E1 failed: expected ${spec.graphs.length + 1} total starts including fallback, got ${started.length}`);
  }
  if (!logText.includes('launchd refused the job: Bootstrap failed: 5')) {
    return simWorldFailure(`${spec.cell} E1 failed: fallback did not record launchd refusal in graph-trigger-tick log`);
  }

  const eventRows = existsSync(eventsFile)
    ? readFileSync(eventsFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { runId: string; kind: string; item?: number; at: number; startedAt?: number })
    : [];
  const startsWithIds = existsSync(startsFile)
    ? readFileSync(startsFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { runId: string })
    : [];
  const completed = eventRows.filter(row => row.kind === 'desk-cycle-complete');
  const measuredCycles = completed.map(row => {
    const items = eventRows.filter(item => item.runId === row.runId && item.kind === 'desk-item');
    const uniqueItems = new Set(items.map(item => item.item).filter((item): item is number => Number.isSafeInteger(item)));
    return { runId: row.runId, cycleMs: row.at - (row.startedAt ?? row.at), missedItems: 24 - uniqueItems.size };
  });
  // C1: independent literal checks of the real child outputs; the live contention comparison stays explicitly unmeasured.
  ctx.recorder.event('own-cpu-share.measurement', { cell: spec.cell, cycles: measuredCycles, baselineCycleSeconds: [76, 91], baselineMissedItems: [14, 35], baselineComparison: 'not-measured' });
  if (measuredCycles.length !== startsWithIds.length || measuredCycles.some(cycle => !(cycle.cycleMs >= 0 && cycle.cycleMs < 76_000) || !(cycle.missedItems >= 0 && cycle.missedItems < 14))) {
    return simWorldFailure(`${spec.cell} C1 failed: every shipped desk cycle must complete below 76s with fewer than 14 missed items`);
  }
  // U1: every shipped start must consume the synthetic event and complete a cycle.
  if (startsWithIds.some(start => !completed.some(done => done.runId === start.runId))) {
    return simWorldFailure(`${spec.cell} U1 failed: a shipped desk start did not produce a completed synthetic event cycle`);
  }

  // Live HQ measurement cannot be reproduced in a deterministic simulation; record explicitly without imitating it.
  ctx.recorder.event('own-cpu-share.live-measurement-note', { cell: spec.cell, note: spec.liveMeasurementNote });
  return { ok: true } as const;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESK-OWN-CPU-SHARE',
    title: 'Desk triggers receive their own CPU share via launchd job isolation',
    run: (ctx) => proveOwnCpuShare(ctx, {
      cell: 'DESK-OWN-CPU-SHARE',
      stageName: 'desk',
      maxChildren: 2,
      graphs: ['gate-desk-agent', 'gate-desk'],
      liveMeasurementNote: 'Live HQ measurement (round time and placed count vs 76-91s and 14-35 items under HQ load) requires live HQ host CPU contention and is not imitated in deterministic sim.',
    }),
  },
];
