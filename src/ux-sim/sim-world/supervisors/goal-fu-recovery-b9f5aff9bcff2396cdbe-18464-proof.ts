// Verify the conductor's original scene reference through SimKit's actual pack resolver and run its registered scenario.
import assert from 'node:assert/strict';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { createScreenEntryService } from '../../../rtcu/screen-entry.js';
import { dirname, join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { simWorldScenarios as desktop } from '../desktop/winmac-second-job-waits-in-line.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-B9F5AFF9BCFF2396CDBE-18464-PROOF',
  title: 'The missing desktop scene is registered and exercises guest scheduling',
  async run(ctx) {
    const resolved = resolveSimKitPackRef('desktop/WINMAC-SECOND-JOB-WAITS-IN-LINE');
    assert.deepEqual(resolved.scenes, ['WINMAC-SECOND-JOB-WAITS-IN-LINE']);
    assert.equal(resolved.world, 'desktop');
    const scenario = desktop.find(row => row.id === 'WINMAC-SECOND-JOB-WAITS-IN-LINE');
    assert(scenario, 'desktop waiting-line scene must be implemented');
    const result = await scenario.run(ctx);
    assert.equal(result.ok, true, 'desktop waiting-line scene must pass');
    let now = 100, wait = false, opened = 0;
    let release!: (value: never) => void;
    const screen = createScreenEntryService({
      stateRoot: () => join(ctx.universeRoot, 'screen-expiry'), platform: () => 'darwin', now: () => now, approvalTtlMs: 5,
      scopeFor: async () => wait ? new Promise<never>(resolve => { release = resolve; }) : ({} as never),
      spawnHelper: () => { opened++; return ({ windowsInput: async () => ({ hwnd: '1', pid: 7, startedAt: '2026-12-22T00:00:00Z', title: 'note.txt' }), dispose: async () => {} }) as never; },
    });
    const person = { sessionId: 'one', isLocalDesktop: true, isOperator: true };
    const request = { app: 'editor', say: 'type "hello"' };
    const prepared = await screen.prepare(person, request);
    assert(prepared.ok, 'expected an approval card');
    opened = 0;
    wait = true;
    const pending = screen.run(person, { ...request, approvalId: prepared.approvalId, planHash: prepared.planHash });
    now = 105;
    release({} as never);
    const expired = await pending;
    assert.equal(expired.reason, 'approval_expired');
    assert.equal(expired.ok, false);
    assert.equal(opened, 0);
    const reused = await screen.run(person, { ...request, approvalId: prepared.approvalId, planHash: prepared.planHash });
    assert.equal(reused.reason, 'approval_invalid');
    let guestRuns = 0;
    const guestScreen = createScreenEntryService({
      platform: () => 'darwin', stateRoot: () => join(ctx.universeRoot, 'guest-file'),
      askModel: async () => JSON.stringify({ rows: [['Item', 'Total'], ['Apples', '12']] }),
      guest: { worker: { start: async (kind: string) => {
        if (kind === 'prepare') return { ok: true, value: { ok: true, vm: 'vm', name: 'Work PC' } };
        guestRuns++; return { ok: false, message: 'unexpected' };
      } } as never },
    });
    const guestRequest = { app: 'Excel', say: 'on the virtual PC, write Item Total Apples 12 as a table and save C:\\work\\sales.xlsx' };
    const card = await guestScreen.prepare(person, guestRequest);
    assert(card.ok, 'expected a guest approval card');
    mkdirSync(dirname(card.file), { recursive: true });
    writeFileSync(card.file, 'another file');
    const refused = await guestScreen.run(person, { ...guestRequest, approvalId: card.approvalId, planHash: card.planHash, rows: card.cells.rows });
    assert.deepEqual(refused, { ok: false, reason: 'file_exists', message: 'The output file now exists. Ask again with another file name.' });
    assert.equal(guestRuns, 0);
    assert.equal(readFileSync(card.file, 'utf8'), 'another file');
    for (const mode of ['expiry', 'file', 'stop'] as const) {
      let clock = 100, runs = 0;
      let start!: () => void, finish!: () => void;
      const started = new Promise<void>(resolve => { start = resolve; });
      const held = new Promise<void>(resolve => { finish = resolve; });
      const queued = createScreenEntryService({
        platform: () => 'darwin', stateRoot: () => join(ctx.universeRoot, `queued-${mode}`), now: () => clock, approvalTtlMs: 5, stopHand: () => {},
        askModel: async () => JSON.stringify({ rows: [['Item', 'Total'], ['Apples', '12']] }),
        guest: { worker: { start: async (kind: string) => {
          if (kind === 'prepare') return { ok: true, value: { ok: true, vm: 'vm', name: 'Work PC' } };
          runs++; start(); await held; return { ok: false, message: 'finished' };
        } } as never },
      });
      const second = { ...person, sessionId: 'two' };
      const firstCard = await queued.prepare(person, guestRequest), secondCard = await queued.prepare(second, guestRequest);
      assert(firstCard.ok && secondCard.ok, 'expected two approval cards');
      const front = queued.run(person, { ...guestRequest, approvalId: firstCard.approvalId, planHash: firstCard.planHash, rows: firstCard.cells.rows });
      await started;
      const waiting = queued.run(second, { ...guestRequest, approvalId: secondCard.approvalId, planHash: secondCard.planHash, rows: secondCard.cells.rows });
      await Promise.resolve();
      assert.equal(runs, 1);
      if (mode === 'expiry') clock = 105;
      if (mode === 'file') { mkdirSync(dirname(secondCard.file), { recursive: true }); writeFileSync(secondCard.file, 'changed'); }
      if (mode === 'stop') await queued.stop(second);
      finish();
      await front;
      const result = await waiting;
      assert.equal(result.ok, false);
      assert.equal(result.reason, mode === 'expiry' ? 'approval_expired' : mode === 'file' ? 'file_exists' : 'stopped');
      assert.equal(runs, 1);
      if (mode === 'file') assert.equal(readFileSync(secondCard.file, 'utf8'), 'changed');
    }
    ctx.recorder.event('recovery.waiting-line', { registered: true, passed: true, expiry: expired.reason, file: refused.reason });
    return { ok: true };
  },
}];
