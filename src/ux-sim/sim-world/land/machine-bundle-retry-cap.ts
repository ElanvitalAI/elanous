// Partial evidence: the Windows merged-item door retains no-test attempts across runs.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { machineDoors } from '../../../land-graph/machine-live.js';
import { adapterJournal } from '../../../land-graph/machine-adapter-retry.js';
import { policy } from '../../../land-graph/machine-bundles.js';
import { measureWindows, runnerJournal, runnerPolicy } from '../../../land-graph/win-receipt-runner.js';
import type { SimWorldScenario } from '../types.js';
import { exerciseBundleVm } from './machine-bundle-vm-evidence.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MACHINE-BUNDLE-RETRY-CAP',
  title: 'Windows bundle no-result attempts stop at the cap',
  async run(ctx) {
    const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    assert.match(head, /^[a-f0-9]{40}$/);
    let clock = Date.parse('2026-12-23T00:00:00Z');
    const items = [101, 102, 103].map(number => ({ key: `windows/${number}/${head}`, topic: 'windows', number, head, title: '', files: [] }));
    const options = { root: ctx.universeRoot, repo: process.cwd(), now: () => clock,
      store: { inspect: () => 'missing', decide: () => 'missing' }, hosts: () => [], open: () => [] } as unknown as Parameters<typeof measureWindows>[0];
    const rows = () => readFileSync(runnerJournal(ctx.universeRoot), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    await measureWindows(options, items);
    await measureWindows(options, items);
    assert.deepEqual(rows().map(r => [r.pr, r.attempt, r.reason]), [[101, 1, 'no-tests'], [102, 1, 'no-tests'], [103, 1, 'no-tests']]);
    for (let i = 0; i < 4; i++) { clock += 300_000; await measureWindows(options, items); }
    assert.deepEqual([101, 102, 103].map(n => rows().filter(r => r.pr === n).length), [3, 3, 3]);
    assert.deepEqual([101, 102, 103].map(n => Boolean(rows().filter(r => r.pr === n).at(-1).handoff)), [true, true, true]);
    const count = join(ctx.universeRoot, 'adapter-calls');
    const adapter = join(ctx.universeRoot, policy.adapter);
    writeFileSync(adapter, `#!/bin/sh\necho attempt >> '${count}'\necho '{}'\n`);
    chmodSync(adapter, 0o755);
    const mac = items.map(item => ({ ...item, key: `mac/${item.number}/${head}`, topic: 'mac' }));
    const measure = machineDoors(options).measure;
    await measure('mac', mac);
    await measure('mac', mac);
    assert.equal(readFileSync(count, 'utf8').trim().split('\n').length, 3);
    clock += 299_999;
    await measure('mac', mac);
    assert.equal(readFileSync(count, 'utf8').trim().split('\n').length, 3);
    clock += 1;
    await measure('mac', mac);
    assert.equal(readFileSync(count, 'utf8').trim().split('\n').length, 6);
    for (let i = 0; i < 3; i++) { clock += 300_000; await measure('mac', mac); }
    assert.equal(readFileSync(count, 'utf8').trim().split('\n').length, 9);
    const adapterRows = readFileSync(adapterJournal(ctx.universeRoot), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(mac.map(item => adapterRows.filter(r => r.key === item.key && r.reason === 'no-result').map(r => r.attempt)), [[1, 2, 3], [1, 2, 3], [1, 2, 3]]);
    assert.deepEqual(mac.map(item => Boolean(adapterRows.find(r => r.key === item.key && r.attempt === 3 && r.reason === 'no-result')?.handoff)), [true, true, true]);
    assert(adapterRows.some(r => r.reason === 'cooldown') && adapterRows.some(r => r.reason === 'attempt-cap'));
    const windows = items.map(item => ({ ...item, key: `windows-adapter/${item.number}/${head}` }));
    // A Windows check goes to the program only where a Windows machine is.
    const measureWin = machineDoors({ ...options, hosts: () => [{ host: 'win-sim', tags: [runnerPolicy().host_tag, 'role:' + runnerPolicy().host_role], roles: [], hq: false, paid: false, paidApproved: false, health: 'healthy' }] } as unknown as typeof options).measure;
    await measureWin('windows', windows);
    await measureWin('windows', windows);
    assert.equal(readFileSync(count, 'utf8').trim().split('\n').length, 12);
    for (let i = 0; i < 4; i++) { clock += 300_000; await measureWin('windows', windows); }
    assert.equal(readFileSync(count, 'utf8').trim().split('\n').length, 18);
    const allRows = readFileSync(adapterJournal(ctx.universeRoot), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(windows.map(item => allRows.filter(r => r.key === item.key && r.reason === 'no-result').map(r => r.attempt)), [[1, 2, 3], [1, 2, 3], [1, 2, 3]]);
    assert.deepEqual(windows.map(item => Boolean(allRows.find(r => r.key === item.key && r.attempt === 3 && r.reason === 'no-result')?.handoff)), [true, true, true]);
    // A directory at the journal path makes the real ledger read fail (not ENOENT).
    const unreadRoot = join(ctx.universeRoot, 'unread-evidence');
    mkdirSync(adapterJournal(unreadRoot), { recursive: true });
    const unreadCount = join(unreadRoot, 'adapter-started');
    const unreadAdapter = join(unreadRoot, policy.adapter);
    writeFileSync(unreadAdapter, `#!/bin/sh\necho started >> '${unreadCount}'\necho '{}'\n`);
    chmodSync(unreadAdapter, 0o755);
    const unreadMeasure = machineDoors({ ...options, root: unreadRoot }).measure;
    await assert.rejects(() => unreadMeasure('mac', [mac[0]!]), /Cannot read machine adapter journal/);
    // Even with no items, an unreadable ledger must not be treated as an empty ledger.
    await assert.rejects(() => unreadMeasure('mac', []), /Cannot read machine adapter journal/);
    assert.equal(existsSync(unreadCount), false);
    await exerciseBundleVm(join(ctx.universeRoot, 'vm-evidence'));
    ctx.recorder.event('land.machine-bundle-retry-cap', { attempts: [3, 3, 3], reason: 'no-result' });
    return { ok: true };
  },
}];
