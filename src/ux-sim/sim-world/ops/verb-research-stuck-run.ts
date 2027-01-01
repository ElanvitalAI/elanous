// VERB-RESEARCH-STUCK-RUN — verb-research recovers stuck runs through stop/resume with zero stuck left
// Drives the REAL recoverStuckVerbRuns + manageGraphRun + runGraph against ledgers in ctx.universeRoot. The stuck runs are real:
// a child runner process executes the real verb-research graph and is SIGKILLed inside its research node, so the ledger says `running`
// with a dead owner. Only the search (fake grounded omni-crawl answer) and the process-start probe (every owner dead) are fake.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { recoverStuckVerbRuns, recoverRecordPath, resumeStoppedRun, type StuckRunReport } from '../../../graph-runner/verb-stuck-runs.js';
import type { GraphRunState } from '../../../graph-runner/runner-types.js';
import { manageGraphRun, runGraph } from '../../../graph-runner/runner.js';
import { researchUnitOutput } from '../../../../scripts/graph-units/verbs/research.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const UNIT = join(REPO, 'graphs/units/verbs/research.yaml');
const DEAD_OWNER = (): number | null => null;

export const groundedSearch = async (topic: string) => ({
  topic, skill: 'omni-crawl', startedAt: '2026-12-21T00:00:00.000Z', finishedAt: '2026-12-21T00:00:01.000Z', durationMs: 1000, ok: true,
  output: 'Verified at https://bun.sh/blog/bun-v1.4.3 and https://github.com/oven-sh/bun/releases.',
});
const groundedBash = async (command: string, options: { env?: NodeJS.ProcessEnv }) => {
  if (!command.replaceAll('"', '').replaceAll("'", '').includes('scripts/graph-units/verbs/research.ts')) throw new Error(`unexpected command: ${command}`);
  const ctx = JSON.parse(readFileSync(options.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as { input: { ask?: string } };
  return { stdout: `${JSON.stringify(await researchUnitOutput(ctx.input.ask ?? '', groundedSearch))}\n`, stderr: '', exitCode: 0 };
};
export const resumeGrounded = (run: GraphRunState, root: string) => resumeStoppedRun(run, root, { runBash: groundedBash });

const ledgerPath = (root: string, runId: string): string => join(root, 'graph-runs', 'verb-research', `${runId}.json`);
const ledger = (root: string, runId: string): Record<string, unknown> => JSON.parse(readFileSync(ledgerPath(root, runId), 'utf8')) as Record<string, unknown>;
const records = (root: string): Record<string, unknown>[] => {
  const file = recoverRecordPath(root, 'verb-research');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>) : [];
};

/** A real runner process killed inside the research node: the ledger stays `running` with a dead owner. */
export function seedStuckRun(base: string, root: string, runId: string): string | null {
  mkdirSync(base, { recursive: true });
  const helper = join(base, `seed-${runId}.ts`);
  writeFileSync(helper, [
    `import { runGraph } from ${JSON.stringify(join(REPO, 'src/graph-runner/runner.ts'))};`,
    `await runGraph(${JSON.stringify(UNIT)}, { runId: ${JSON.stringify(runId)}, input: { ask: 'Bun 1.4.3 release notes' }, quiet: true, routeGraphEvents: false,`,
    `  deps: { root: ${JSON.stringify(root)}, runBash: async () => { process.kill(process.pid, 'SIGKILL'); return { stdout: '', stderr: '', exitCode: 0 }; } } });`,
  ].join('\n'));
  const child = spawnSync(process.execPath, [helper], { encoding: 'utf8', timeout: 60_000 });
  if (child.signal !== 'SIGKILL') return `seed ${runId}: runner was not killed (signal ${child.signal} status ${child.status} ${child.stderr.slice(0, 200)})`;
  const status = ledger(root, runId).status;
  return status === 'running' ? null : `seed ${runId}: ledger status ${String(status)} (want running)`;
}

const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

const isGreen = (report: StuckRunReport): boolean => report.stuckRemaining.length === 0 && report.failures.length === 0;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'VERB-RESEARCH-STUCK-RUN',
    title: 'verb-research recovers stuck runs through stop/resume with zero stuck left',
    async run(ctx) {
      const bad = (diff: string) => simWorldFailure(diff, diff.split('\n')[0]);
      const expectEq = (label: string, got: unknown, want: unknown): string | null =>
        canon(got) === canon(want) ? null : `${label} is wrong: expected ${JSON.stringify(want)}, observed ${JSON.stringify(got)}.`;
      const world = (name: string) => { const root = join(ctx.universeRoot, name); mkdirSync(root, { recursive: true }); return root; };
      const seed = (name: string, ids: string[]): { root: string; error: string | null } => {
        const root = world(name);
        for (const id of ids) { const error = seedStuckRun(join(ctx.universeRoot, `${name}-seed`), root, id); if (error) return { root, error }; }
        return { root, error: null };
      };
      const check = (...errors: (string | null)[]) => errors.find((e) => e !== null) ?? null;

      // 1 · repair ON: two stuck runs → stop → resume → grounded done, zero stuck, final states recorded.
      const on = seed('repair-on', ['stuck-a', 'stuck-b']);
      if (on.error) return bad(on.error);
      const reportOn = await recoverStuckVerbRuns({ root: on.root, repair: true, processStartMs: DEAD_OWNER, resume: resumeGrounded });
      ctx.recorder.event('stuck-run.repair-on', { found: reportOn.found, finalStates: reportOn.finalStates });
      const onRecord = records(on.root);
      const onNodes = ledger(on.root, 'stuck-a').nodes as { nodeId: string; output?: unknown }[];
      const entry = (parseYaml(readFileSync(UNIT, 'utf8')) as { entry: string }).entry;
      const rawOutput = onNodes.find((node) => node.nodeId === entry)?.output;
      const researchOutput = (typeof rawOutput === 'string' ? JSON.parse(rawOutput) : rawOutput) as { evidence?: { grounded?: boolean; reason?: string; citationCount?: number } } | undefined;
      const onError = check(
        expectEq('repair-on flag in report and record', [reportOn.repair, onRecord[0]?.repair], [true, true]),
        expectEq('repair-on failures in report and record', [reportOn.failures, onRecord[0]?.failures], [[], []]),
        expectEq('repair-on found', [...reportOn.found].sort(), ['stuck-a', 'stuck-b']),
        expectEq('repair-on stuckRemaining', reportOn.stuckRemaining, []),
        expectEq('repair-on final states', reportOn.finalStates, { 'stuck-a': 'done', 'stuck-b': 'done' }),
        expectEq('repair-on ledger a', [ledger(on.root, 'stuck-a').status, ledger(on.root, 'stuck-a').path], ['done', ['research', 'done']]),
        expectEq('repair-on ledger b status', ledger(on.root, 'stuck-b').status, 'done'),
        expectEq('repair-on grounded evidence', [researchOutput?.evidence?.grounded, researchOutput?.evidence?.reason, researchOutput?.evidence?.citationCount], [true, 'grounded', 2]),
        expectEq('repair-on record count', onRecord.length, 1),
        expectEq('repair-on record stuckRemains', onRecord[0]?.stuckRemains, false),
        expectEq('repair-on record finalStates', onRecord[0]?.finalStates, { 'stuck-a': 'done', 'stuck-b': 'done' }),
        canon(onRecord[0]?.stopped) === canon(['stuck-a', 'stuck-b']) && canon(onRecord[0]?.resumed) === canon(['stuck-a', 'stuck-b'])
          ? null : `The recovery record must show both runs stopped and resumed: expected ["stuck-a","stuck-b"] for each, observed stopped=${JSON.stringify(onRecord[0]?.stopped)} resumed=${JSON.stringify(onRecord[0]?.resumed)}.`,
      );
      if (onError) return bad(onError);

      // 2 · repair OFF: the same world stays RED — the stuck run is still `running` and reported.
      const off = seed('repair-off', ['stuck-c']);
      if (off.error) return bad(off.error);
      const reportOff = await recoverStuckVerbRuns({ root: off.root, repair: false, processStartMs: DEAD_OWNER, resume: resumeGrounded });
      const offError = check(
        expectEq('repair-off flag in report and record', [reportOff.repair, records(off.root)[0]?.repair], [false, false]),
        expectEq('repair-off recorded final and remaining', [records(off.root)[0]?.finalStates, records(off.root)[0]?.stuckRemaining], [{ 'stuck-c': 'running' }, ['stuck-c']]),
        expectEq('repair-off found', reportOff.found, ['stuck-c']),
        expectEq('repair-off stuckRemaining', reportOff.stuckRemaining, ['stuck-c']),
        expectEq('repair-off ledger status', ledger(off.root, 'stuck-c').status, 'running'),
        expectEq('verdict repair-on green', isGreen(reportOn), true),
        expectEq('verdict repair-off green', isGreen(reportOff), false),
      );
      if (offError) return bad(offError);

      // 3 · restart injected during stop/resume: a restart after stop leaves a recorded `failed`; a restart mid-resume leaves `running`
      //     again and the next pass finishes it.
      const restart = seed('restart', ['stuck-d', 'stuck-e']);
      if (restart.error) return bad(restart.error);
      const afterStop = await recoverStuckVerbRuns({
        root: restart.root, repair: true, processStartMs: DEAD_OWNER,
        resume: async (run) => { if (run.runId === 'stuck-d') throw new Error('restart: runner killed after stop'); throw new Error('unreachable'); },
        stop: (run, root) => {
          if (run.runId === 'stuck-e') throw new Error('restart: runner killed before stop');
          return recoverStopReal(run.runId, root);
        },
      });
      const afterStopRecord = records(restart.root)[0];
      const restartError = check(
        expectEq('restart pass-1 final states', afterStop.finalStates, { 'stuck-d': 'failed', 'stuck-e': 'running' }),
        expectEq('restart pass-1 failures', afterStop.failures.map((f) => [f.runId, f.phase]), [['stuck-d', 'resume'], ['stuck-e', 'stop']]),
        expectEq('restart pass-1 stuckRemaining', afterStop.stuckRemaining, ['stuck-e']),
        expectEq('restart pass-1 record', afterStopRecord?.finalStates, { 'stuck-d': 'failed', 'stuck-e': 'running' }),
      );
      if (restartError) return bad(restartError);
      // The restart killed the resumer of stuck-d after its stop; it is now failed + resumable (not stuck). Pass 2 sweeps what still runs.
      const afterRestart = await recoverStuckVerbRuns({ root: restart.root, repair: true, processStartMs: DEAD_OWNER, resume: resumeGrounded });
      const pass2Error = check(
        expectEq('restart pass-2 found', afterRestart.found, ['stuck-e']),
        expectEq('restart pass-2 final states', afterRestart.finalStates, { 'stuck-e': 'done' }),
        expectEq('restart pass-2 stuckRemaining', afterRestart.stuckRemaining, []),
        expectEq('restart ledger d', ledger(restart.root, 'stuck-d').status, 'failed'),
        expectEq('restart records', records(restart.root).length, 2),
      );
      if (pass2Error) return bad(pass2Error);

      // 4 · run-state write failure injected: failure record names the phase and the report says a stuck run remains.
      const fail = seed('write-fail', ['stuck-f']);
      if (fail.error) return bad(fail.error);
      const reportFail = await recoverStuckVerbRuns({
        root: fail.root, repair: true, processStartMs: DEAD_OWNER, resume: resumeGrounded,
        stop: () => { throw new Error("EROFS: read-only file system, rename 'stuck-f.json.tmp'"); },
      });
      const failRecord = records(fail.root)[0];
      const failError = check(
        expectEq('write-fail failures', reportFail.failures.map((f) => [f.runId, f.phase]), [['stuck-f', 'stop']]),
        expectEq('write-fail error text', reportFail.failures[0]?.error.includes('EROFS'), true),
        expectEq('write-fail stuckRemains', [reportFail.stuckRemains, reportFail.stuckRemaining], [true, ['stuck-f']]),
        expectEq('write-fail ledger', ledger(fail.root, 'stuck-f').status, 'running'),
        expectEq('write-fail record', [failRecord?.stuckRemains, (failRecord?.failures as { phase: string }[] | undefined)?.map((f) => f.phase)], [true, ['stop']]),
        expectEq('write-fail verdict', isGreen(reportFail), false),
      );
      if (failError) return bad(failError);

      // E1: the actual atomic ledger write fails, while the recovery record remains writable.
      const diskFail = seed('actual-write-fail', ['stuck-disk']);
      if (diskFail.error) return bad(diskFail.error);
      mkdirSync(`${ledgerPath(diskFail.root, 'stuck-disk')}.${process.pid}.tmp`);
      const diskReport = await recoverStuckVerbRuns({ root: diskFail.root, repair: true, processStartMs: DEAD_OWNER, resume: resumeGrounded });
      const diskRecord = records(diskFail.root)[0];
      const diskError = check(
        expectEq('E1 actual write failure phase', diskReport.failures.map((f) => [f.runId, f.phase]), [['stuck-disk', 'stop']]),
        expectEq('E1 actual write failure error', diskReport.failures[0]?.error.includes('EISDIR'), true),
        expectEq('E1 actual write failure remaining', [diskReport.stuckRemains, diskReport.stuckRemaining, ledger(diskFail.root, 'stuck-disk').status], [true, ['stuck-disk'], 'running']),
        expectEq('E1 actual write failure record', [diskRecord?.stuckRemains, (diskRecord?.failures as { phase: string }[] | undefined)?.map((f) => f.phase)], [true, ['stop']]),
      );
      if (diskError) return bad(diskError);

      // U1 grounding boundary: external search returns prose without citations; the product must reject it.
      const ungrounded = await researchUnitOutput('Bun 1.4.3 release notes', async (topic) => ({
        topic, skill: 'omni-crawl', startedAt: '2026-12-21T00:00:00.000Z', finishedAt: '2026-12-21T00:00:01.000Z', durationMs: 1000, ok: true,
        output: 'Bun release notes without a citation.',
      }));
      const groundingError = check(
        expectEq('U1 ungrounded outcome', ungrounded.outcome, 'failed'),
        expectEq('U1 ungrounded evidence', [ungrounded.evidence.grounded, ungrounded.evidence.reason, ungrounded.evidence.citationCount], [false, 'missing-citations', 0]),
      );
      if (groundingError) return bad(groundingError);

      // 4b · the recovery record itself cannot be written: the run is still repaired and the record failure is reported.
      const recFail = seed('record-fail', ['stuck-g']);
      if (recFail.error) return bad(recFail.error);
      mkdirSync(recoverRecordPath(recFail.root, 'verb-research'), { recursive: true });
      const reportRec = await recoverStuckVerbRuns({ root: recFail.root, repair: true, processStartMs: DEAD_OWNER, resume: resumeGrounded });
      const recError = check(
        expectEq('record-fail failures', reportRec.failures.map((f) => f.phase), ['record']),
        expectEq('record-fail final', reportRec.finalStates, { 'stuck-g': 'done' }),
        expectEq('record-fail stuckRemaining', reportRec.stuckRemaining, []),
      );
      if (recError) return bad(recError);

      appendFileSync(join(ctx.universeRoot, 'verdicts.txt'), 'on=green off=red restart=recorded write-fail=reported\n');
      ctx.recorder.event('stuck-run.verdicts', { repairOn: 'green', repairOff: 'red', stuckAfterRepair: 0 });
      return { ok: true };
    },
  },
];

function recoverStopReal(runId: string, root: string) { return manageGraphRun('verb-research', runId, 'stop', root, DEAD_OWNER); }
