import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere, seePiece } from '../../../kit/grid/captain-live.js';
import { envelopeId, type WorkEnvelope } from '../../../kit/grid/envelope.js';
import type { SimWorldScenario } from '../types.js';
import { plainWork as envelope } from '../fleet/grid-work-envelope.js';

const T0 = Date.parse('2026-12-24T00:00:00Z');
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

async function verifyLegacyEnvelopeCompat(root: string) {
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'package.json'), '{"name":"t","type":"module"}\n');
  writeFileSync(join(repo, 'src/list.ts'), 'export const list = 0;\n');
  writeFileSync(join(repo, 'src/fine.test.ts'), "import { test, expect } from 'bun:test';\ntest('fine', () => { expect(1).toBe(1); });\n");
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'start');
  const base = git(repo, 'rev-parse', 'HEAD');

  // 1. Legacy envelope with neither `scene` nor `show` on any condition.
  const legacyEnv: WorkEnvelope = envelope({
    do: 'Repair src/list.ts without scene or show.',
    done: [
      { id: 'D1', text: 'src/list.ts has no type error' },
      { id: 'D2', text: 'No other file has a new type error' },
    ],
    write: ['src/list.ts'],
  });
  const legacyId = envelopeId(legacyEnv);

  const freshDir = join(root, 'fresh');
  mkdirSync(freshDir, { recursive: true });
  writeFileSync(join(freshDir, 'chunk.json'), JSON.stringify({
    batch: 'cf-1',
    captain: 'captain-a',
    base,
    places: 1,
    tries: 2,
    envelopes: [legacyEnv],
  }));
  writeFileSync(join(freshDir, 'lease.json'), JSON.stringify({
    batch: 'cf-1',
    captain: 'captain-a',
    until: T0 + 60 * 60_000,
  }));

  const freshEnd = await captainHere(freshDir, repo, {
    now: () => T0,
    see: (chunk, e, head, joined) => seePiece(freshDir, repo, chunk, e, head, joined),
    batch: async (goal) => {
      const wt = join(root, 'wt-fresh');
      git(repo, 'worktree', 'add', '-q', '-b', 'body-fresh', wt, goal.base);
      writeFileSync(join(wt, 'src/list.ts'), 'export const list = 1;\n');
      git(wt, 'add', '-A');
      const receipt = [`GRID_RECEIPT ${legacyId}`, 'D1 proven tsc clean', 'D2 proven no other errors', 'GRID_END'].join('\n');
      git(wt, 'commit', '-qm', `repair list\n\n${receipt}`);
      const head = git(wt, 'rev-parse', 'HEAD');
      return [{ id: goal.id, state: 'done', summary: `CODE body-fresh ${goal.base}..${head}` }];
    },
  });

  // The word of the maker is no proof: nobody saw it, so it is not taken and goes to the reader.
  assert.deepEqual([freshEnd.done, freshEnd.said, freshEnd.stuck], [0, 1, 0], `nothing named: ${JSON.stringify(freshEnd)}`);
  assert.equal(freshEnd.head, null, 'what nobody saw is not gathered');
  assert.match(freshEnd.read[0]!.why, /D1: nothing is named that shows it/u);

  // 1b. A reader decides such a piece: its «no» keeps it out, its «yes» lets it in.
  for (const answer of ['no', 'yes'] as const) {
    const readDir = join(root, `read-${answer}`);
    mkdirSync(readDir, { recursive: true });
    writeFileSync(join(readDir, 'chunk.json'), JSON.stringify({ batch: `cf-read-${answer}`, captain: 'captain-a', base, places: 1, tries: 1, envelopes: [legacyEnv] }));
    writeFileSync(join(readDir, 'lease.json'), JSON.stringify({ batch: `cf-read-${answer}`, captain: 'captain-a', until: T0 + 60 * 60_000 }));
    let asked = 0;
    const readEnd = await captainHere(readDir, repo, {
      now: () => T0,
      see: (chunk, e, head, joined) => seePiece(readDir, repo, chunk, e, head, joined),
      batch: async (goal) => {
        const wt = join(root, `wt-read-${answer}`);
        git(repo, 'worktree', 'add', '-q', '-b', `body-read-${answer}`, wt, goal.base);
        writeFileSync(join(wt, 'src/list.ts'), 'export const list = 3;\n');
        git(wt, 'add', '-A');
        git(wt, 'commit', '-qm', `done\n\nGRID_RECEIPT ${legacyId}\nD1 proven done\nD2 proven done\nGRID_END`);
        return [{ id: goal.id, state: 'done', summary: `CODE body-read-${answer} ${goal.base}..${git(wt, 'rev-parse', 'HEAD')}`, answeredBy: [{ provider: 'p', model: 'maker' }], sessionId: `maker-${answer}` }];
      },
      read: { companyOf: () => 'a company', batch: async (goal) => {
        asked++;
        return [{ id: goal.id, state: 'done', summary: '', reply: `GRID_READ ${legacyId}\nD1 ${answer} src/list.ts:1\nD2 ${answer} src/list.ts:1\nGRID_END`, answeredBy: [{ provider: 'p', model: 'reader' }], sessionId: `reader-${answer}` }];
      } },
    });
    assert.equal(asked, 1, 'the reader is asked once');
    const rowsRead = readFileSync(join(readDir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { envelope: string; settled: string });
    assert.deepEqual([readEnd.done, readEnd.agreed, rowsRead.some(r => r.settled === 'taken')], answer === 'no' ? [0, 0, false] : [0, 1, false], `${answer}: ${JSON.stringify(readEnd)}`);
    assert.equal(readEnd.head === null, answer === 'no', `the commit after a reader said ${answer}`);
  }

  // 2. Restart on a folder where an earlier captain recorded `settled: 'said'` for the legacy envelope.
  const restartDir = join(root, 'restart');
  mkdirSync(restartDir, { recursive: true });
  const wtRestart = join(root, 'wt-restart');
  git(repo, 'worktree', 'add', '-q', '-b', 'body-restart', wtRestart, base);
  writeFileSync(join(wtRestart, 'src/list.ts'), 'export const list = 2;\n');
  git(wtRestart, 'add', '-A');
  git(wtRestart, 'commit', '-qm', 'repair list restart');
  const priorHead = git(wtRestart, 'rev-parse', 'HEAD');

  const explicitEmptyEnv: WorkEnvelope = envelope({
    do: 'Explicit empty show stays said.',
    done: [{ id: 'D1', text: 'explicitly empty show', show: [] }],
    write: ['src/list.ts'],
  });
  const emptyId = envelopeId(explicitEmptyEnv);
  // What #53317 repaired stays: an earlier captain could not see it, this one can run its test and takes it without a new body.
  const seenEnv: WorkEnvelope = envelope({
    do: 'Repair src/list.ts, shown by a test.',
    done: [{ id: 'D1', text: 'the test passes', show: ['src/fine.test.ts'] }],
    write: ['src/list.ts'],
  });
  const seenId = envelopeId(seenEnv);

  writeFileSync(join(restartDir, 'chunk.json'), JSON.stringify({
    batch: 'cf-2',
    captain: 'captain-a',
    base,
    places: 1,
    tries: 2,
    envelopes: [seenEnv, legacyEnv, explicitEmptyEnv],
  }));
  writeFileSync(join(restartDir, 'lease.json'), JSON.stringify({
    batch: 'cf-2',
    captain: 'captain-a',
    until: T0 + 60 * 60_000,
  }));
  writeFileSync(join(restartDir, 'receipts.jsonl'), [
    JSON.stringify({
      at: new Date(T0 - 60_000).toISOString(),
      settled: 'said',
      envelope: seenId,
      lines: [{ id: 'D1', state: 'proven', by: 'the test' }],
      complete: true,
      why: 'D1: the check did not run',
      head: priorHead,
    }),
    JSON.stringify({
      at: new Date(T0 - 60_000).toISOString(),
      settled: 'said',
      envelope: legacyId,
      lines: [
        { id: 'D1', state: 'proven', by: 'tsc clean' },
        { id: 'D2', state: 'proven', by: 'no other errors' },
      ],
      complete: true,
      why: 'D1: nothing is named that shows it; D2: nothing is named that shows it',
      head: priorHead,
    }),
    JSON.stringify({
      at: new Date(T0 - 60_000).toISOString(),
      settled: 'said',
      envelope: emptyId,
      lines: [{ id: 'D1', state: 'proven', by: 'words only' }],
      complete: true,
      why: 'D1: nothing is named that shows it',
      head: priorHead,
    }),
  ].join('\n') + '\n');

  let batchCalls = 0;
  const restartEnd = await captainHere(restartDir, repo, {
    now: () => T0,
    see: (chunk, e, head, joined) => seePiece(restartDir, repo, chunk, e, head, joined),
    batch: async () => {
      batchCalls++;
      throw new Error('batch should not be called for already-receipted said envelopes');
    },
  });

  assert.equal(batchCalls, 0, 'restart should re-evaluate without re-running batch');
  assert.deepEqual([restartEnd.done, restartEnd.said, restartEnd.stuck], [1, 2, 0], `restart: ${JSON.stringify(restartEnd)}`);
  assert.ok(restartEnd.head !== null, 'the restarted measured commit should be gathered');
  assert.equal(git(repo, 'show', `${restartEnd.head}:src/list.ts`), 'export const list = 2;');
  assert.deepEqual(restartEnd.read.map(r => r.envelope).sort(), [legacyId, emptyId].sort(), 'nothing named and an empty show stay in read alike');
  const rows = readFileSync(join(restartDir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { envelope: string; settled: string });
  assert.equal(rows.filter(r => r.envelope === seenId).at(-1)?.settled, 'taken');
  assert.ok(!rows.some(r => r.envelope === legacyId && r.settled === 'taken'), 'a restart takes nothing on the word of its maker');

  // 3. Mixed PR (one measurable condition + one legacy condition without scene/show):
  //    join.start shortcut must NOT skip batch even when the measurable condition is green.
  const prBranch = 'pr-mixed';
  git(repo, 'branch', prBranch, base);
  const wtPr = join(root, 'wt-pr-mixed');
  git(repo, 'worktree', 'add', '-q', wtPr, prBranch);
  writeFileSync(join(wtPr, 'src/pr.ts'), 'export const pr = 1;\n');
  git(wtPr, 'add', '-A');
  git(wtPr, 'commit', '-qm', 'pr mixed change');
  const prHead = git(repo, 'rev-parse', prBranch);

  writeFileSync(join(repo, 'src/ok.test.ts'), "import { test, expect } from 'bun:test';\ntest('ok', () => { expect(1).toBe(1); });\n");
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'main adds passing test');
  const mainHead = git(repo, 'rev-parse', 'HEAD');

  const mixedPrEnv: WorkEnvelope = envelope({
    do: 'Repair src/pr.ts with mixed measurable and legacy conditions.',
    done: [
      { id: 'D1', text: 'ok test passes', show: ['src/ok.test.ts'] },
      { id: 'D2', text: 'legacy prose condition without scene or show' },
    ],
    write: ['src/pr.ts'],
    from: { pr: 53317, branch: prBranch, head: prHead },
  });
  const mixedId = envelopeId(mixedPrEnv);
  const mixedDir = join(root, 'mixed-pr');
  mkdirSync(mixedDir, { recursive: true });
  writeFileSync(join(mixedDir, 'chunk.json'), JSON.stringify({
    batch: 'cf-3',
    captain: 'captain-a',
    base: mainHead,
    places: 1,
    tries: 2,
    envelopes: [mixedPrEnv],
  }));
  writeFileSync(join(mixedDir, 'lease.json'), JSON.stringify({
    batch: 'cf-3',
    captain: 'captain-a',
    until: T0 + 60 * 60_000,
  }));

  let mixedBatchCalls = 0;
  const mixedEnd = await captainHere(mixedDir, repo, {
    now: () => T0,
    see: (chunk, e, head, joined) => seePiece(mixedDir, repo, chunk, e, head, joined),
    batch: async (goal) => {
      mixedBatchCalls++;
      git(wtPr, 'reset', '-q', '--hard', goal.base);
      writeFileSync(join(wtPr, 'src/pr.ts'), 'export const pr = 2;\n');
      git(wtPr, 'add', '-A');
      const receipt = [`GRID_RECEIPT ${mixedId}`, 'D1 proven ok test passes', 'D2 proven legacy condition checked', 'GRID_END'].join('\n');
      git(wtPr, 'commit', '-qm', `repair mixed pr\n\n${receipt}`);
      const head = git(wtPr, 'rev-parse', 'HEAD');
      return [{ id: goal.id, state: 'done', summary: `CODE ${prBranch} ${goal.base}..${head}` }];
    },
  });

  assert.equal(mixedBatchCalls, 1, 'mixed PR with unmeasured legacy condition must not skip batch via join.start shortcut');
  assert.deepEqual([mixedEnd.done, mixedEnd.said, mixedEnd.stuck], [0, 1, 0], `mixed pr: ${JSON.stringify(mixedEnd)}`);
  assert.equal(mixedEnd.own.length, 0, 'one condition nobody saw keeps the pull request from being handed over');
  assert.equal(git(repo, 'show', `${mixedEnd.read[0]!.head}:src/pr.ts`), 'export const pr = 2;', 'the reader gets the new commit');

  return { freshDone: freshEnd.done, restartDone: restartEnd.done, restartSaid: restartEnd.said, mixedBatchCalls };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COREFIX-53267-1',
    title: 'What nobody could see goes to the reader, and a restart takes what can be measured by now',
    async run(ctx) {
      try {
        ctx.recorder.event('grid', { seen: await verifyLegacyEnvelopeCompat(ctx.universeRoot) });
        return { ok: true as const };
      } catch (error) {
        return {
          ok: false as const,
          reason: 'a piece was taken on the word of its maker, or a measurable one was blocked on restart',
          diff: String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 1800),
        };
      }
    },
  },
];
