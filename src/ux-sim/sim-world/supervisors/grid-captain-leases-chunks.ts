// SCENE-WRITE-GRID-CAPTAIN-LEASES-CHUNKS — Exclusive chunk ownership, retention, partial handoff, no duplicate work, and stale result rejection
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere, contractOf, type CaptainPorts } from '../../../kit/grid/captain-live.js';
import { runCaptain, type GridAnswer } from '../../../kit/grid/captain.js';
import { envelopeId, parseEnvelope, type GridReceipt, type WorkEnvelope } from '../../../kit/grid/envelope.js';
import { plainWork } from '../fleet/grid-work-envelope.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-24T00:00:00Z');
const MIN = 60_000;
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

const greenSee: CaptainPorts['see'] = async (_chunk, e) =>
  new Map(e.done.map(d => [d.id, { state: 'green' as const, by: 'seen' }]));

const saidSee: CaptainPorts['see'] = async (_chunk, e) =>
  new Map(e.done.map(d => [d.id, { state: 'said' as const, by: 'unverified' }]));

const receiptFor = (e: WorkEnvelope): string =>
  [`GRID_RECEIPT ${envelopeId(e)}`, ...e.done.map(d => `${d.id} proven check`), 'GRID_END'].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRID-CAPTAIN-LEASES-CHUNKS',
    title: 'Exclusive chunk ownership, retention, partial handoff, no duplicate work, and stale result rejection',
    async run(ctx) {
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`);
      const repo = join(root, 'repo');
      const worktrees: string[] = [];

      try {
        mkdirSync(join(repo, 'src'), { recursive: true });
        git(repo, 'init', '-q', '-b', 'main');
        const names = ['a', 'b', 'c', 'd'];
        const offset = Math.abs(ctx.seed) % names.length;
        const ordered = [...names.slice(offset), ...names.slice(0, offset)];
        for (const f of ordered) {
          writeFileSync(join(repo, `src/${f}.ts`), `export const ${f} = 0;\n`);
        }
        git(repo, 'add', '-A');
        git(repo, 'commit', '-qm', 'base');
        const base = git(repo, 'rev-parse', 'HEAD');

        // #53267: parseEnvelope accepts `show` on done items, and contractOf caps core rows at 4.
        const envelopes: WorkEnvelope[] = ordered.map(f => {
          const candidate = plainWork({
            do: `Repair src/${f}.ts.`,
            write: [`src/${f}.ts`],
            done: [
              { id: 'D1', text: `src/${f}.ts passes`, show: ['kept'] },
              { id: 'D2', text: `No regression for src/${f}.ts` },
            ],
          });
          const parsed = parseEnvelope(candidate);
          assert.equal(parsed.ok, true, `parseEnvelope must accept show field on ${f}`);
          return candidate;
        });
        assert.equal(contractOf('x', [...envelopes, ...envelopes]).core.length, 4, 'contractOf caps core rows at 4');

        const byName = (l: string): WorkEnvelope => envelopes.find(e => e.write[0] === `src/${l}.ts`)!;
        const batchName = `fc-lease-${ctx.seed}`;

        // 1. Concurrent lease requests on the same HQ chunk row: only one captain holds it; live captain retains it and its results are accepted.
        const concurrentDir = join(root, 'concurrent');
        const concurrentDirB = join(root, 'concurrent-b');
        mkdirSync(concurrentDir, { recursive: true });
        mkdirSync(concurrentDirB, { recursive: true });

        let clock = T0;
        const writeLease = (dir: string, captain: string, until: number, turn: number, batch = batchName) =>
          writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch, captain, until, turn }));

        writeFileSync(
          join(concurrentDir, 'chunk.json'),
          JSON.stringify({ batch: batchName, captain: 'captain-a', base, places: 1, tries: 1, envelopes }),
        );
        writeLease(concurrentDir, 'captain-a', T0 + 20 * MIN, 1);

        let activeHolder: string | null = null;
        const hqAcquire = (captain: string): number | null => {
          if (activeHolder === null || activeHolder === captain) {
            activeHolder = captain;
            return clock + 20 * MIN;
          }
          return null;
        };

        const ranA: string[] = [];
        const ranB: string[] = [];
        const activeFiles = new Set<string>();

        const makeBatch = (who: string, log: string[], stopAfter?: number): CaptainPorts['batch'] =>
          async goal => {
            const match = /src\/([a-d])\.ts/u.exec(goal.goal);
            const letter = match![1]!;
            const env = byName(letter);
            for (const f of env.write) {
              assert.equal(activeFiles.has(f), false, `${f} must not be held by two bodies at once`);
              activeFiles.add(f);
            }
            log.push(letter);
            await new Promise(r => setTimeout(r, 2));
            for (const f of env.write) activeFiles.delete(f);

            if (stopAfter !== undefined && log.length >= stopAfter) {
              clock = T0 + 25 * MIN;
              return [{ id: goal.id, state: 'failed', summary: 'captain died mid-chunk' }];
            }

            const wt = join(root, `wt-${who}-${letter}-${log.length}`);
            worktrees.push(wt);
            git(repo, 'worktree', 'add', '-q', '-b', `branch-${who}-${letter}-${log.length}`, wt, goal.base);
            writeFileSync(join(wt, `src/${letter}.ts`), `export const ${letter} = 1;\n`);
            git(wt, 'add', '-A');
            const summary = receiptFor(env);
            git(wt, 'commit', '-qm', `fix ${letter}\n\n${summary}`);
            const head = git(wt, 'rev-parse', 'HEAD');
            return [{ id: goal.id, state: 'done', summary: `CODE branch-${who}-${letter}-${log.length} ${goal.base}..${head}\n${summary}` }];
          };

        // Concurrent runCaptain requests for the same chunk: captain-a wins, captain-b is refused.
        const [rcA, rcB] = await Promise.all([
          runCaptain({
            lease: { batch: batchName, captain: 'captain-a', until: hqAcquire('captain-a') ?? 0, envelopes: envelopes.slice(0, 2) },
            places: 1,
            now: () => clock,
            renew: () => hqAcquire('captain-a'),
            batch: async (group): Promise<GridAnswer[]> => group.map(e => ({ envelope: envelopeId(e), reply: receiptFor(e) })),
            settle: (r: GridReceipt) => (activeHolder === 'captain-a' && r.complete ? 'taken' : 'late'),
          }),
          runCaptain({
            lease: { batch: batchName, captain: 'captain-b', until: hqAcquire('captain-b') ?? 0, envelopes: envelopes.slice(0, 2) },
            places: 1,
            now: () => clock,
            renew: () => hqAcquire('captain-b'),
            batch: async (group): Promise<GridAnswer[]> => {
              ranB.push(...group.map(e => e.write[0]!));
              return group.map(e => ({ envelope: envelopeId(e), reply: receiptFor(e) }));
            },
            settle: () => 'late',
          }),
        ]);
        assert.deepEqual([rcA.done, rcA.said, rcA.stopped], [2, 0, null], 'concurrent winner finishes its work');
        assert.deepEqual([rcB.done, rcB.said, rcB.stopped, ranB.length], [0, 0, 'lease-lost', 0], 'concurrent loser gets no work');

        // At the exact expiry instant, the live entry point must not place work.
        const expiredDir = join(root, 'expired');
        mkdirSync(expiredDir, { recursive: true });
        writeFileSync(join(expiredDir, 'chunk.json'), JSON.stringify({ batch: batchName, captain: 'captain-a', base, places: 1, tries: 1, envelopes }));
        writeLease(expiredDir, 'captain-a', T0, 1);
        let expiredCalls = 0;
        const expired = await captainHere(expiredDir, repo, {
          now: () => T0,
          see: greenSee,
          batch: async () => { expiredCalls++; return []; },
        });
        assert.equal(expired.stopped, 'lease-lost', 'lease is lost at its expiry instant');
        assert.equal(expired.done, 0, 'expired lease completes no work');
        assert.equal(expiredCalls, 0, 'expired lease places no work');
        assert.equal(existsSync(join(expiredDir, 'captain.json')), false, 'an expired lease must not claim a captain slot');

        // Live captain-a runs in concurrentDir while captain-b also tries to run with the same lease.
        writeFileSync(
          join(concurrentDirB, 'chunk.json'),
          JSON.stringify({ batch: batchName, captain: 'captain-b', base, places: 1, tries: 1, envelopes }),
        );
        writeLease(concurrentDirB, 'captain-a', T0 + 20 * MIN, 1);

        const [firstA, intruderB] = await Promise.all([
          captainHere(concurrentDir, repo, {
            batch: makeBatch('a', ranA, 3),
            see: greenSee,
            now: () => clock,
          }),
          captainHere(concurrentDirB, repo, {
            batch: makeBatch('b-intruder', ranB),
            see: greenSee,
            now: () => clock,
          }),
        ]);

        assert.equal(intruderB.stopped, 'lease-lost', 'live captain retains lease against concurrent requester');
        assert.equal(intruderB.done, 0, 'intruder completes nothing');
        assert.equal(ranB.length, 0, 'intruder places no work while captain-a is alive');

        assert.equal(firstA.stopped, 'lease-lost', 'captain-a stops when its lease expires on death');
        assert.equal(firstA.branch, null, 'dead captain does not ship incomplete chunk');
        assert.deepEqual(ranA, ordered.slice(0, 3), 'captain-a finished 2 and died on 3rd');

        const receiptsAfterA = readFileSync(join(concurrentDir, 'receipts.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .map(l => JSON.parse(l) as { settled: string; envelope: string });
        const takenAfterA = receiptsAfterA.filter(r => r.settled === 'taken').map(r => r.envelope);
        assert.equal(takenAfterA.length, 2, 'live captain results were accepted as taken');

        // 2. Reassignment after captain death: captain-b takes over turn 2; only unfinished work runs; completed work is not repeated.
        clock = T0 + 26 * MIN;
        writeFileSync(
          join(concurrentDir, 'chunk.json'),
          JSON.stringify({ batch: batchName, captain: 'captain-b', base, places: 1, tries: 1, envelopes }),
        );
        writeLease(concurrentDir, 'captain-b', T0 + 60 * MIN, 2);

        const ranNextB: string[] = [];
        const endB = await captainHere(concurrentDir, repo, {
          batch: makeBatch('b', ranNextB),
          see: greenSee,
          now: () => clock,
        });

        assert.equal(endB.stopped, null, 'next captain completes chunk');
        assert.equal(endB.done, 4, 'all 4 pieces are done');
        assert.equal(endB.left.length, 0, 'no pieces left');
        assert.equal(endB.branch, `grid/${batchName}`, 'gathered branch is created');
        assert.deepEqual(ranNextB, ordered.slice(2), 'only unfinished pieces run; finished pieces are not repeated');

        // 3. Stale result rejection: old captain (turn 1) tries to submit a late result after turn 2 took over.
        const staleDir = join(root, 'stale');
        mkdirSync(staleDir, { recursive: true });
        writeFileSync(
          join(staleDir, 'chunk.json'),
          JSON.stringify({ batch: `${batchName}-stale`, captain: 'captain-a', base, places: 1, tries: 1, envelopes: envelopes.slice(0, 1) }),
        );
        writeLease(staleDir, 'captain-a', T0 + 60 * MIN, 1, `${batchName}-stale`);

        const staleEnd = await captainHere(staleDir, repo, {
          see: greenSee,
          now: () => T0 + 26 * MIN,
          batch: async goal => {
            writeLease(staleDir, 'captain-b', T0 + 80 * MIN, 2, `${batchName}-stale`);
            const wt = join(root, 'wt-stale');
            worktrees.push(wt);
            git(repo, 'worktree', 'add', '-q', '-b', 'branch-stale', wt, goal.base);
            writeFileSync(join(wt, `src/${ordered[0]}.ts`), `export const ${ordered[0]} = 999;\n`);
            git(wt, 'add', '-A');
            const summary = receiptFor(envelopes[0]!);
            git(wt, 'commit', '-qm', `stale\n\n${summary}`);
            const head = git(wt, 'rev-parse', 'HEAD');
            return [{ id: goal.id, state: 'done', summary: `CODE branch-stale ${goal.base}..${head}\n${summary}` }];
          },
        });
        assert.equal(staleEnd.stopped, 'lease-lost', 'stale result from old holder triggers lease-lost');
        assert.equal(staleEnd.done, 0, 'stale result is not counted as done');
        assert.equal(existsSync(join(staleDir, 'end.json')), false, 'stale captain must not write end.json');

        // 4. #53267 check: runCaptain and captainHere count as done only what was seen green; unverified receipts become `said`.
        const saidRun = await runCaptain({
          lease: { batch: `${batchName}-said`, captain: 'captain-a', until: T0 + 60 * MIN, envelopes: envelopes.slice(0, 1) },
          places: 1,
          now: () => T0,
          renew: () => T0 + 60 * MIN,
          batch: async group => group.map(e => ({ envelope: envelopeId(e), reply: receiptFor(e) })),
          settle: () => 'said',
        });
        assert.deepEqual(saidRun, { done: 0, said: 1, stuck: 0, stopped: null }, 'runCaptain tracks said separately from done');

        const saidDir = join(root, 'said');
        mkdirSync(saidDir, { recursive: true });
        writeFileSync(
          join(saidDir, 'chunk.json'),
          JSON.stringify({ batch: `${batchName}-said`, captain: 'captain-a', base, places: 1, tries: 1, envelopes: envelopes.slice(0, 1) }),
        );
        writeLease(saidDir, 'captain-a', T0 + 60 * MIN, 1, `${batchName}-said`);
        const saidLive = await captainHere(saidDir, repo, {
          see: saidSee,
          now: () => T0,
          batch: async goal => {
            const wt = join(root, 'wt-said');
            worktrees.push(wt);
            git(repo, 'worktree', 'add', '-q', '-b', 'branch-said', wt, goal.base);
            writeFileSync(join(wt, `src/${ordered[0]}.ts`), `export const ${ordered[0]} = 2;\n`);
            git(wt, 'add', '-A');
            const summary = receiptFor(envelopes[0]!);
            git(wt, 'commit', '-qm', `said\n\n${summary}`);
            const head = git(wt, 'rev-parse', 'HEAD');
            return [{ id: goal.id, state: 'done', summary: `CODE branch-said ${goal.base}..${head}\n${summary}` }];
          },
        });
        assert.deepEqual([saidLive.done, saidLive.said, saidLive.read.length], [0, 1, 1], 'captainHere counts unverified work as said, not done');

        ctx.recorder.event('grid.lease', {
          seed: ctx.seed,
          ranA,
          ranNextB,
          takenAfterA: takenAfterA.length,
          endDone: endB.done,
          staleStopped: staleEnd.stopped,
          said: saidLive.said,
        });
        ctx.recorder.event('simkit.metric', {
          tasks: 4,
          completed: endB.done,
          hints: 0,
          calls: ranA.length + ranNextB.length,
          costUsd: 0,
          timeMs: 1,
        });

        return { ok: true as const };
      } catch (error) {
        return simWorldFailure(
          'GRID-CAPTAIN-LEASES-CHUNKS invariant failed',
          error instanceof Error ? error.stack ?? error.message : String(error),
        );
      } finally {
        for (const wt of worktrees) {
          try {
            if (existsSync(wt)) rmSync(wt, { recursive: true, force: true });
          } catch {
            // ignore cleanup errors
          }
        }
        try {
          if (existsSync(repo)) git(repo, 'worktree', 'prune');
        } catch {
          // ignore cleanup errors
        }
        try {
          if (existsSync(root)) rmSync(root, { recursive: true, force: true });
        } catch {
          // ignore cleanup errors
        }
      }
    },
  },
];
