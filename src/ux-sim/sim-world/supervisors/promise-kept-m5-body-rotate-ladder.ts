// PROMISE-KEPT-M5-BODY-ROTATE-LADDER — Timed-out body turn rotates through all four ladder stages and commits once
import { deepStrictEqual, equal, ok } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadElanImplementPolicy } from '../../../kit/elan-implement/index.js';
import { implementHome, runElanImplementTick, type ElanImplementWorld } from '../../../kit/elan-implement/live.js';
import { join } from 'node:path';
import { createBodyHandler, loadBodyHandlerPolicy, type BodyDoor } from '../../../graph-runner/body-handler.js';
import type { InProcessHandlerResult } from '../../../graph-runner/in-process-registry.js';
import { loadHeteroBodyContract, parseHandoffReference, verifyHandoffManifest, type HeteroDoor } from '../../../kit/hetero-body/contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => spawnSync('git', args, {
  cwd,
  encoding: 'utf8',
  env: {
    NODE_ENV: 'test',
    PATH: process.env.PATH ?? '',
    GIT_AUTHOR_NAME: 'sim',
    GIT_AUTHOR_EMAIL: 'sim@example.invalid',
    GIT_COMMITTER_NAME: 'sim',
    GIT_COMMITTER_EMAIL: 'sim@example.invalid',
  },
});

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const r1 = git(dir, 'init', '-q');
  equal(r1.status, 0, `git init failed: ${r1.stderr}`);
  writeFileSync(join(dir, 'README.md'), '# ladder\n');
  equal(git(dir, 'add', 'README.md').status, 0);
  equal(git(dir, 'commit', '-qm', 'base').status, 0);
}

function commitCount(dir: string): number {
  const out = git(dir, 'rev-list', '--count', 'HEAD');
  equal(out.status, 0, `git rev-list failed: ${out.stderr}`);
  return Number(out.stdout.trim()) - 1;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-M5-BODY-ROTATE-LADDER',
    title: 'Timed-out body turn rotates through all four ladder stages and commits once',
    async run(ctx) {
      const contract = loadHeteroBodyContract();
      const shipped = loadBodyHandlerPolicy();
      const stages: readonly HeteroDoor[] = ['native', 'fleet-child-harness', 'subagent', 'mission'];
      const bodies = stages.map(door => {
        const body = Object.keys(shipped.bodies).find(id => contract.doors[id] === door);
        ok(body, `Missing policy body for ${door}`);
        return body;
      });
      const policy = { ...shipped, bodies: Object.fromEntries(bodies.map(body => [body, shipped.bodies[body]!])) };
      const weights = Object.fromEntries(bodies.map((body, index) => [body, bodies.length - index]));
      const goal = 'Deliver ladder-result.md and record one commit';

      try {
        // C1 + U1 + E1: two consecutive timeouts on the same leading body still rotate through all 4 stages and record 1 commit each.
        for (const runName of ['timeout-round-1', 'timeout-round-2'] as const) {
          const workdir = join(ctx.universeRoot, runName);
          initRepo(workdir);
          const calls: string[] = [];
          const doors = Object.fromEntries(stages.map(door => [door, (async req => {
            calls.push(req.door);
            if (door !== 'mission') {
              return { ended: 'timeout', text: `Synthetic timeout at ${door}` };
            }
            writeFileSync(join(req.workdir, 'ladder-result.md'), `Completed by ${req.body}\n`);
            equal(git(req.workdir, 'add', 'ladder-result.md').status, 0);
            equal(git(req.workdir, 'commit', '-qm', `deliver (${runName})`).status, 0);
            return { ended: 'ok', text: 'Committed ladder-result.md' };
          }) satisfies BodyDoor]));

          const handler = createBodyHandler({ doors, policy: () => policy, installed: () => true, fallbackWeights: () => weights });
          const result = await handler({
            graphId: ctx.scenarioId,
            runId: `${ctx.scenarioId}-${runName}`,
            nodeId: runName,
            input: { body: bodies[0], ask: goal, kind: 'doc', context: { workdir } },
            outputs: {},
          }) as InProcessHandlerResult;

          deepStrictEqual(calls, [...stages], `Expected doors ${JSON.stringify(stages)}; observed ${JSON.stringify(calls)}`);
          const tried = result.evidence?.tried as { body: string; ended: string; why?: string }[];
          ok(Array.isArray(tried), `Expected a tried array; observed ${JSON.stringify(tried)}`);
          deepStrictEqual(tried.map(t => t.body), bodies, `Expected bodies ${JSON.stringify(bodies)}; observed ${JSON.stringify(tried.map(t => t.body))}`);
          deepStrictEqual(tried.map(t => t.ended), ['timeout', 'timeout', 'timeout', 'ok'], `Expected endings ["timeout","timeout","timeout","ok"]; observed ${JSON.stringify(tried.map(t => t.ended))}`);
          equal(result.outcome, 'done', `Expected outcome done; observed ${result.outcome}`);
          const receipt = result.result as Record<string, unknown>;
          ok(receipt, `Expected a receipt; observed ${JSON.stringify(receipt)}`);
          equal(receipt.door, 'mission', `Expected mission door; observed ${JSON.stringify(receipt.door)}`);
          equal(receipt.body, bodies[3], `Expected body ${bodies[3]}; observed ${JSON.stringify(receipt.body)}`);
          const commits = commitCount(workdir);
          equal(commits, 1, `Expected 1 commit; observed ${commits}`);
          const ref = parseHandoffReference(receipt.handoff_ref);
          ok(ref, 'Mission body must publish a handoff');
          const handoff = verifyHandoffManifest(contract, ref.artifactsDir, ref.manifestPath, ref.manifestSha256);
          ok(handoff.ok && handoff.outcome === 'ready', 'Published handoff must verify');
          equal(handoff.readFile('ladder-result.md')?.toString(), `Completed by ${bodies[3]}\n`);
        }

        // Observe two actual failures of one leased body and a busy main thread in the same
        // supervisor state and repository. The clock and body doors are the outside world.
        {
          const workdir = join(ctx.universeRoot, 'one-run-placement');
          initRepo(workdir);
          const startHead = git(workdir, 'rev-parse', 'HEAD').stdout.trim();
          const policy = loadElanImplementPolicy();
          const cell = 'LAND-REPAIR-19731';
          let now = Date.parse('2026-12-22T00:00:00Z');
          const calls: string[] = [];
          const observations: string[] = [];
          const stops: string[] = [];
          let turn: 'working' | 'ended' = 'working';
          const world: ElanImplementWorld = {
            now: () => new Date(now),
            board: () => ({ version: '9.9.9', cells: [{ id: cell, status: 'yellow', updatedAt: new Date(now - 3_600_000).toISOString() }] }),
            openPrs: () => new Map([[19731, { number: 19731, head: startHead, branch: 'fixture' }]]),
            commitsSince: () => { throw new Error('Unexpected commit comparison with unchanged HEAD'); },
            weights: () => Object.fromEntries(policy.brainDoors.map((brain, index) => [brain, policy.brainDoors.length - index])),
            doors: {
              'main-thread': {
                async start() { calls.push('main-thread'); return { refused: 'exclusive: main thread busy' }; },
                async observe() { throw new Error('Refused main thread must not be observed'); },
                async stop() { throw new Error('Refused main thread must not be stopped'); },
              },
              'harness-child': {
                async start() { calls.push('harness-child'); return { refused: 'harness unavailable' }; },
                async observe() { throw new Error('Refused harness must not be observed'); },
                async stop() { throw new Error('Refused harness must not be stopped'); },
              },
              subagent: {
                async start(t) { calls.push(`subagent:${t.brain}`); return { run: `subagent:${t.brain}` }; },
                async observe(l) { observations.push(l.run); return { state: turn, note: `${l.run} ended with nothing` }; },
                async stop(l) { stops.push(l.run); },
              },
            },
          };
          const tick = async () => {
            now += 1;
            const result = await runElanImplementTick(workdir, 'DSP', world, policy);
            equal(result.status, 'ok', `Expected supervisor tick ok; observed ${result.status}: ${JSON.stringify(result.lines)}`);
          };
          await tick(); // exclusive main thread refuses
          await tick(); // harness unavailable
          await tick(); // first subagent brain is leased
          now += (policy.leaseWallMin + 1) * 60_000;
          await tick(); // a turn that still works past the wall keeps its lease: the time alone fails no body
          equal(calls.length, 3, `Expected no new body while the turn works; observed ${JSON.stringify(calls)}`);
          deepStrictEqual(stops, [], `Expected no stop while the turn works; observed ${JSON.stringify(stops)}`);
          turn = 'ended';
          await tick(); // the turn ended without a commit: the same subagent body is leased with another brain
          await tick(); // second subagent turn ends without a commit
          const ledgerPath = join(implementHome(workdir, 'DSP'), 'ledger.jsonl');
          const rows = readFileSync(ledgerPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
          const failed = rows.filter(row => row.do === 'relet-from' || (row.do === 'giveup' && row.body === 'subagent'));
          deepStrictEqual(calls, ['main-thread', 'harness-child', `subagent:${policy.brainDoors[0]}`, `subagent:${policy.brainDoors[1]}`],
            `Expected main-thread, harness-child, and two subagent starts; observed ${JSON.stringify(calls)}`);
          ok(rows.some(row => row.do === 'lease' && row.body === 'main-thread' && row.refused === 'exclusive: main thread busy'),
            `Expected exclusive main-thread refusal in ledger; observed ${JSON.stringify(rows)}`);
          deepStrictEqual(failed.map(row => row.body), ['subagent', 'subagent'], `Expected two failures of subagent; observed ${JSON.stringify(failed)}`);
          for (const [index, row] of failed.entries()) {
            const cause = `subagent:${policy.brainDoors[index]} ended with nothing`;
            ok(String(row.why).includes(cause), `Expected failure ${index + 1} to say "${cause}"; observed ${JSON.stringify(row)}`);
          }
          equal(new Set(observations).size, 2, `Expected two distinct subagent runs; observed ${JSON.stringify(observations)}`);
          equal(stops.length, 2, `Expected both subagent runs stopped; observed ${JSON.stringify(stops)}`);
          equal(commitCount(workdir), 0, `Expected no commit in placement probe; observed ${commitCount(workdir)}`);
        }

        // E1: exhaustion must retain the final body's cause, without producing a commit.
        {
          const workdir = join(ctx.universeRoot, 'last-body-fails');
          initRepo(workdir);
          const calls: string[] = [];
          const cause = 'mission body ran out of capacity';
          const doors = Object.fromEntries(stages.map(door => [door, (async req => {
            calls.push(req.door);
            return { ended: 'timeout', text: door === 'mission' ? cause : `Synthetic timeout at ${door}` };
          }) satisfies BodyDoor]));
          const handler = createBodyHandler({ doors, policy: () => policy, installed: () => true, fallbackWeights: () => weights });
          const result = await handler({
            graphId: ctx.scenarioId, runId: `${ctx.scenarioId}-last-body-fails`, nodeId: ctx.scenarioId,
            input: { body: bodies[0], ask: goal, kind: 'doc', context: { workdir } }, outputs: {},
          }) as InProcessHandlerResult;
          deepStrictEqual(calls, [...stages], `Expected all four doors; observed ${JSON.stringify(calls)}`);
          equal(result.outcome, 'failed', `Expected failed outcome; observed ${result.outcome}`);
          equal(commitCount(workdir), 0, `Expected no commit; observed ${commitCount(workdir)}`);
          ok(result.error?.includes(cause), `Expected terminal error containing ${JSON.stringify(cause)}; observed ${JSON.stringify(result.error)}`);
        }

        // Guard: allow_fallback=false does not rotate on timeout
        {
          const workdir = join(ctx.universeRoot, 'no-fallback');
          initRepo(workdir);
          const calls: string[] = [];
          const doors = Object.fromEntries(stages.map(door => [door, (async req => {
            calls.push(req.door);
            return { ended: 'timeout', text: `Synthetic timeout at ${door}` };
          }) satisfies BodyDoor]));
          const handler = createBodyHandler({ doors, policy: () => policy, installed: () => true, fallbackWeights: () => weights });
          const result = await handler({
            graphId: ctx.scenarioId,
            runId: `${ctx.scenarioId}-no-fallback`,
            nodeId: ctx.scenarioId,
            input: { body: bodies[0], ask: goal, kind: 'doc', context: { workdir } },
            nodeInput: { allow_fallback: false },
            outputs: {},
          }) as InProcessHandlerResult;
          deepStrictEqual(calls, ['native']);
          equal(result.outcome, 'failed');
          equal(commitCount(workdir), 0);
        }

        // Guard: aborted parent signal does not rotate on timeout
        {
          const workdir = join(ctx.universeRoot, 'aborted');
          initRepo(workdir);
          const calls: string[] = [];
          const ac = new AbortController();
          ac.abort('cancelled');
          const doors = Object.fromEntries(stages.map(door => [door, (async req => {
            calls.push(req.door);
            return { ended: 'timeout', text: `Synthetic timeout at ${door}` };
          }) satisfies BodyDoor]));
          const handler = createBodyHandler({ doors, policy: () => policy, installed: () => true, fallbackWeights: () => weights });
          const result = await handler({
            graphId: ctx.scenarioId,
            runId: `${ctx.scenarioId}-aborted`,
            nodeId: ctx.scenarioId,
            input: { body: bodies[0], ask: goal, kind: 'doc', context: { workdir } },
            signal: ac.signal,
            outputs: {},
          }) as InProcessHandlerResult;
          deepStrictEqual(calls, ['native']);
          equal(result.outcome, 'failed');
          equal(commitCount(workdir), 0);
        }

        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 10 });
        ctx.recorder.event('promise-kept-body-rotate-ladder', { stages, bodies });
        return { ok: true };
      } catch (error) {
        return simWorldFailure('Timed-out body turn ladder rotation failed', String(error));
      }
    },
  },
];
