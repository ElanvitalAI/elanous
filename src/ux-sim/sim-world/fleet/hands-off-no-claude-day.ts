// HANDS-OFF-NO-CLAUDE-DAY: partial evidence for the council's overdue action deadline.
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { HandsOffVerification } from '../../../kit/pipeline-council/hands-off.js';
import { runCouncilNode } from '../../../kit/pipeline-council/node.js';
import { decideActs, checkActs, readActs, type Board } from '../../../kit/pipeline-council/acts.js';
import { loadCouncil } from '../../../kit/pipeline-council/node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HANDS-OFF-NO-CLAUDE-DAY',
  title: 'Council detects an action not taken within 20 minutes',
  async run(ctx) {
    const p = loadCouncil().policy.acts;
    if (!p) return simWorldFailure('missing acts policy', 'missing acts policy');
    const now = Date.parse('2026-12-24T00:00:00Z');
    const home = join(ctx.universeRoot, 'council');
    const board = { at: new Date(now).toISOString(), verdict: { front: 'land' }, stages: [{ id: 'land', owner: 'FLOW', lever: 'repair', red: true, value: 49, target: 50, queue: 1 }] } as unknown as Board;
    const ordered: string[] = [];
    const io = { said: () => [], order: (stage: string) => { ordered.push(stage); }, value: async () => null, cell: () => ({ id: 'repair', taken: false }) };
    const acts = await decideActs(home, board, p, io, now);
    const early = checkActs(home, board, p, { said: () => [], taken: () => false }, now + 19 * 60_000);
    const due = checkActs(home, board, p, { said: () => [], taken: () => false }, now + 20 * 60_000);
    const repeat = checkActs(home, board, p, { said: () => [], taken: () => false }, now + 20 * 60_000);
    const ok = ordered.join(',') === 'land' && acts.length === 1 && acts[0]?.due === '2026-12-24T00:20:00.000Z' && early.length === 0 && due.length === 1 && due[0]?.result === 'not-run' && repeat.length === 0 && readActs(home).length === 1;
    ctx.recorder.event('deadline', { ordered, due: acts[0]?.due, results: due });
    // Only the external fleet observations are fixtures; the shipped node computes every verdict and count.
    const root = join(ctx.universeRoot, 'hands-off-evidence');
    mkdirSync(root, { recursive: true });
    const makeEvidence = () => ({
      hours: Array.from({ length: 24 }, (_, h) => ({
        at: new Date(now + h * 3_600_000).toISOString(),
        pullRequests: Array.from({ length: 50 }, (_, i) => ({
          mergedAt: new Date(now + h * 3_600_000 + i * 1_000).toISOString(),
          mergedBy: i < 45 ? 'system' : 'human',
        })),
      })),
      commands: [] as { at: string; command: string }[],
      ownerResponses: [] as { shortfallAt: string; cause: string; action: string; actedAt: string }[],
    });
    const run = async (name: string, evidence: ReturnType<typeof makeEvidence>) => {
      const file = join(root, `${name}.json`);
      writeFileSync(file, JSON.stringify(evidence));
      return await runCouncilNode({ nodeInput: { operation: 'hands-off-verify' }, input: { vars: { stateRoot: root, handsOffEvidenceFile: file } }, outputs: {} }) as unknown as HandsOffVerification;
    };
    const green = await run('green', makeEvidence());
    if (!green.ok || green.report?.hours !== 24 || green.report.minimumLandedPerHour !== 50 || green.report.merged !== 1200 || green.report.systemMerged !== 1080 || green.report.systemShare !== 0.9 || green.report.claudeCommands !== 0 || green.report.countedBy !== 'hands-off-verifier')
      return simWorldFailure(`C1/C2 expected green, 24 hours, minimum 50, 1080/1200 system merges (90%), zero Claude commands and verifier counts; observed ${JSON.stringify(green)}`);
    ctx.recorder.event('hands-off.green', { expected: green.expected, observed: green.observed, report: green.report });

    const short = makeEvidence();
    short.hours[7]!.pullRequests.pop();
    const at = short.hours[7]!.at;
    short.ownerResponses.push({ shortfallAt: at, cause: 'blocked lane', action: 'repair lane', actedAt: new Date(Date.parse(at) + 20 * 60_000).toISOString() });
    const cases: { name: string; evidence: ReturnType<typeof makeEvidence>; check: (r: HandsOffVerification) => boolean; expected: string }[] = [
      { name: 'shortfall', evidence: short, check: r => !r.ok && r.report.minimumLandedPerHour === 49 && r.report.shortfalls.length === 1 && r.report.responseFailures.length === 0, expected: '49 lands rejected, with a valid response at 20 minutes' },
    ];
    const missingHour = makeEvidence(); missingHour.hours.pop();
    cases.push({ name: 'missing-hour', evidence: missingHour, check: r => !r.ok && r.report.hours === 23, expected: '23 hours rejected' });
    const gap = makeEvidence(); gap.hours[12]!.at = new Date(now + 12 * 3_600_000 + 60_000).toISOString();
    cases.push({ name: 'gap', evidence: gap, check: r => !r.ok && r.report.hours === 24, expected: '24 noncontiguous hours rejected' });
    const share = makeEvidence(); share.hours[0]!.pullRequests[0]!.mergedBy = 'human';
    cases.push({ name: 'share', evidence: share, check: r => !r.ok && r.report.systemMerged === 1079 && r.report.merged === 1200 && r.report.systemShare === 1079 / 1200, expected: '1079/1200 system merges rejected' });
    const command = makeEvidence(); command.commands.push({ at: new Date(now).toISOString(), command: 'claude --help' });
    cases.push({ name: 'command', evidence: command, check: r => !r.ok && r.report.claudeCommands === 1, expected: 'one Claude command rejected' });
    for (const variant of ['missing', 'cause', 'action', 'late'] as const) {
      const e = makeEvidence(); e.hours[7]!.pullRequests.pop();
      if (variant !== 'missing') e.ownerResponses.push({ shortfallAt: at, cause: variant === 'cause' ? '' : 'blocked lane', action: variant === 'action' ? '' : 'repair lane', actedAt: new Date(Date.parse(at) + (variant === 'late' ? 20 * 60_000 + 1 : 20 * 60_000)).toISOString() });
      cases.push({ name: `response-${variant}`, evidence: e, check: r => !r.ok && r.report.shortfalls.length === 1 && r.report.responseFailures.length === 1, expected: `${variant} owner response reported as a failure` });
    }
    for (const test of cases) {
      const result = await run(test.name, test.evidence);
      if (!test.check(result)) return simWorldFailure(`${test.name}: expected ${test.expected}; observed ${JSON.stringify(result)}`);
      ctx.recorder.event('hands-off.case', { name: test.name, expected: test.expected, observed: result.observed, report: result.report });
    }
    if (!ok) return simWorldFailure('20 minute overdue detection failed', '20 minute overdue detection failed');

    // Drive the same queue -> train entry used by the live train manager. SCM, build and
    // checks are synthetic boundaries; only actual train land calls mutate the SCM.
    const flowRoot = join(ctx.universeRoot, 'hands-off-flow');
    const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    const cars = new Map<number, Car>();
    let queue: QueueLine[] = [];
    let clock = now;
    let main = 0;
    const sha = (n: number) => n.toString(16).padStart(40, '0');
    const merges: { number: number; at: string }[] = [];
    const events: Record<string, unknown>[] = [];
    const commands: { at: string; command: string }[] = [];
    const ports: TrainPorts = {
      main: async () => sha(1_000_000 + main),
      build: async (_base, batch) => ({ commit: sha(2_000_000 + main), merged: [...batch], conflicts: [] }),
      check: async () => { clock += 30_000; return { verdict: 'green', detail: 'synthetic checks pass' }; },
      land: async car => {
        if (merges.some(m => m.number === car.pr)) return { landed: false, detail: 'already merged' };
        clock += 5_000;
        merges.push({ number: car.pr, at: new Date(clock).toISOString() });
        main++;
        return { landed: true, detail: 'SCM merged', mergeSha: sha(1_000_000 + main) };
      },
      now: () => clock,
      ledger: event => events.push(event),
    };
    for (let h = 0; h < 24; h++) {
      clock = Math.max(clock, now + h * 3_600_000);
      for (let i = 0; i < 50; i++) {
        const pr = h * 50 + i + 1;
        cars.set(pr, { pr, head: sha(pr), files: [`src/f${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: `PREGATE-GREEN/${pr}` });
        queue.push({ pr, note: '' });
      }
      const result = await serveQueue({
        queue: { read: () => queue, take: ids => { queue = queue.filter(line => !ids.includes(line.pr)); }, requeue: lines => { queue.push(...lines); } },
        resolve: async ids => ({ cars: ids.map(id => cars.get(id)!), skipped: [] }),
        runTrain: (batch, hooks) => runLandTrain(batch, ports, hooks?.pickPolicy ?? policy, { ...hooks, root: flowRoot }),
        ledger: ports.ledger, now: () => clock, workers: () => 1,
        wait: async () => { await new Promise<void>(resolve => setImmediate(resolve)); },
        stop: () => true,
      }, policy);
      ctx.recorder.event('hands-off.flow-hour', { hour: h, result, pending: queue.length, clock: new Date(clock).toISOString() });
    }
    const hours = Array.from({ length: 24 }, (_, h) => {
      const start = now + h * 3_600_000;
      return { at: new Date(start).toISOString(), pullRequests: merges.filter(m => Date.parse(m.at) >= start && Date.parse(m.at) < start + 3_600_000).map(m => ({ mergedAt: m.at, mergedBy: 'system' })) };
    });
    const flow = await run('actual-flow', { hours, commands, ownerResponses: [] });
    if (!flow.ok || queue.length !== 0 || merges.length !== 1200 || flow.report.merged !== merges.length || flow.report.systemMerged !== merges.length || flow.report.hours !== 24 || flow.report.minimumLandedPerHour < 50 || flow.report.systemShare < 0.9 || flow.report.claudeCommands !== 0 || flow.report.countedBy !== 'hands-off-verifier')
      return simWorldFailure(`C1/C2 queue and train flow expected >=50 per hour and >=90% system merges without Claude; observed ${JSON.stringify(flow.report)}; queue remaining ${queue.length}, train events ${JSON.stringify(events.slice(-10))}`);
    return { ok: true };
  },
}];
