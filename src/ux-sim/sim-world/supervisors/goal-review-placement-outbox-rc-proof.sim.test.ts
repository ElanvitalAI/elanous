import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  EX_TEMPFAIL, livePlacementDeps, loadReviewPlacementPolicy, OUTBOX_LEDGERS,
  placeSelfReview, seedOutboxTar, type PlacementRunDeps,
} from '../../../agent-substrate/review-placement.js';

const pr = 48511;
const args = [String(pr)];

function scene(fetch: () => { rc: number; stdout: Buffer }, merge: PlacementRunDeps['mergeOutbox']) {
  const localHost = randomUUID(), host = randomUUID(), id = randomUUID();
  const events: string[] = [];
  const deps: PlacementRunDeps = {
    hosts: () => ({ localCap: 0, hosts: [{ host, cap: 1, load1: 0, ncpu: 1 }] }), // Source: #48511 regression fixture — no local slot, one idle remote slot forces placement.
    place: ({ candidates }) => candidates.map(candidate => candidate.host),
    localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null,
    // Replay the same remote call so the retry can fetch the retained archive.
    seedOutbox: () => null, callId: () => id,
    sleep: () => { throw new Error('Unexpected placement wait'); }, now: () => 0,
    log: event => { if (event.startsWith('outbox-')) events.push(event); },
    ssh: (_, command) => {
      if (command.includes('tar -cf - .') && command.includes(id)) {
        events.push('fetch');
        return fetch();
      }
      if (command.startsWith('rm -rf ')) events.push(command.includes(id) ? 'remove' : 'unexpected removal');
      return { rc: 0, stdout: Buffer.alloc(0) };
    },
    mergeOutbox: async tar => {
      const result = await merge(tar);
      events.push('merged');
      return result;
    },
  };
  const run = (loop = false) => placeSelfReview({
    localHost, policy: loadReviewPlacementPolicy(), reviewArgv: args, prArgs: args, env: {},
    ...(loop ? { loopBody: async () => ({ rc: 0 }) } : {}),
  }, deps);
  return { events, run };
}

test('ordinary SSH 255 retains the verdict until a successful pull saves it at HQ', async () => {
  const root = mkdtempSync(join(tmpdir(), 'placement-'));
  try {
    const outbox = join(root, 'remote');
    const remote = join(outbox, OUTBOX_LEDGERS[0]);
    const hq = join(root, 'hq');
    const ledger = join(hq, OUTBOX_LEDGERS[0]);
    const row = JSON.stringify({ phase: 'result', meta: { pr, verdict: 'pass' } });
    mkdirSync(dirname(remote), { recursive: true });
    writeFileSync(remote, row + '\n');
    const archive = seedOutboxTar(outbox, [pr])!;
    let rc = 255;
    const { events, run } = scene(() => ({ rc, stdout: rc ? Buffer.alloc(0) : archive }), livePlacementDeps(hq).mergeOutbox);
    expect(await run()).toBe(EX_TEMPFAIL);
    expect(events).toEqual(['fetch', 'outbox-retained']);
    expect(existsSync(ledger)).toBe(false);
    rc = 0;
    expect(await run()).toBe(0);
    expect(readFileSync(ledger, 'utf8').trim()).toBe(row);
    expect(events.slice(2)).toEqual(['fetch', 'merged', 'outbox-merged', 'remove']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('partial bytes on failure and any unsaved judgment both prevent cleanup', async () => {
  let rc = 255;
  const { events, run } = scene(() => ({ rc, stdout: Buffer.from('partial') }), async () => ({
    appended: {}, jud: [{ pr: String(pr), ok: true }, { pr: String(pr + 1), ok: false }],
  }));
  expect(await run()).toBe(EX_TEMPFAIL);
  expect(events).toEqual(['fetch', 'outbox-retained']);
  rc = 0;
  expect(await run()).toBe(EX_TEMPFAIL);
  expect(events.slice(2)).toEqual(['fetch', 'merged', 'outbox-merged', 'outbox-retained']);
});

test('empty success needs no ordinary merge, while loop bodies require bytes', async () => {
  const { events, run } = scene(() => ({ rc: 0, stdout: Buffer.alloc(0) }), async () => {
    throw new Error('Unexpected merge');
  });
  expect(await run()).toBe(75);
  expect(events).toEqual(['fetch', 'outbox-retained']);
  expect(await run(true)).toBe(75);
  expect(events.slice(2)).toEqual(['fetch', 'outbox-retained']);
});
