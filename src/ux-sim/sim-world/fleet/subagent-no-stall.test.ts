import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSimWorlds } from '../kernel.js';
import { asksDoctorOverAThread } from './subagent-no-stall.js';
import { createResidenceHands } from '../../../worker/residence-hands.js';

for (const only of ['SUBAGENT-NO-STALL', 'SUBAGENT-NO-STALL-THREAD-DIES', 'SUBAGENT-NO-STALL-PUSH-REPAIR', 'SUBAGENT-NO-STALL-LATE-COLLECT']) test(`${only} passes in both SimKit engines`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'no-stall-'));
  try {
    const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only, stateRoot, runId: 'no-stall', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict), JSON.stringify(result.scenarios).slice(0, 3000)).toEqual(['pass', 'pass']);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);

test('an in-flight collect receives the result saved by concurrent cleanup', async () => {
  const root = mkdtempSync(join(tmpdir(), 'collect-race-'));
  try {
    const entry = join(root, 'hand.ts');
    writeFileSync(entry, `self.onmessage = ({ data: m }) => {
      if (m.t === 'spawn') return postMessage({ t: 'done', id: m.id, value: { ref: 'capsule' } });
      if (m.method === 'cleanup') return setTimeout(() => postMessage({ t: 'done', id: m.id, value: {
        report: { salvaged: [], removed: [], left: [] }, last: { tail: null, result: { ok: true, summary: 'finished' } }
      } }), 50);
      if (m.method === 'collect') postMessage({ t: 'done', id: m.id, error: 'no collect for capsule' });
    };`);
    const driver = createResidenceHands(1, pathToFileURL(entry))(async () => { throw new Error('unexpected body'); });
    const spawned = await driver.spawn({} as never, {} as never, () => {});
    const cleanup = driver.cleanup!(spawned.ref, {} as never);
    const collected = driver.collect(spawned.ref, {} as never, 'done');
    expect(await collected as unknown).toEqual({ tail: null, result: { ok: true, summary: 'finished' } });
    expect(await cleanup as unknown).toEqual({ salvaged: [], removed: [], left: [] });
    await expect(driver.collect('unknown', {} as never, 'done')).rejects.toThrow('unknown capsule');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('a body on a thread asks the doctor under its goal, and its session gets the answer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'asks-doctor-'));
  try { expect(await asksDoctorOverAThread(root)).toEqual({ ok: true }); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
