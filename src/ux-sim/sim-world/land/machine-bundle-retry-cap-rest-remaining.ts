import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { simCli } from '../../in-process-cli.js';
import { join } from 'node:path';
import { machineDoors } from '../../../land-graph/machine-live.js';
import { policy } from '../../../land-graph/machine-bundles.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { runnerJournal, runnerPolicy, type measureWindows } from '../../../land-graph/win-receipt-runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MACHINE-BUNDLE-RETRY-CAP-REST-REMAINING',
  title: 'Machine retry exhaustion reaches the operator',
  async run(ctx) {
    const root = ctx.universeRoot;
    const count = join(root, 'calls');
    const adapter = join(root, policy.adapter);
    writeFileSync(adapter, `#!/bin/sh\necho attempt >> '${count}'\necho '{}'\n`);
    chmodSync(adapter, 0o755);
    let clock = Date.parse('2026-12-23T00:00:00Z');
    const input = { root, repo: process.cwd(), now: () => clock,
      store: { inspect: () => 'missing', decide: () => 'missing' }, open: () => [],
      // A check is started only where its machine is there.
      hosts: () => [{ host: 'win-sim', tags: [runnerPolicy().host_tag, 'role:' + runnerPolicy().host_role], roles: [], hq: false, paid: false, paidApproved: false, health: 'healthy' }],
    } as unknown as Parameters<typeof measureWindows>[0];
    const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    assert.match(head, /^[a-f0-9]{40}$/);
    const mac = { key: `mac/42/${head}`, topic: 'mac', number: 42, head, files: [], title: '' };
    const win = { key: `windows/43/${head}`, topic: 'windows', number: 43, head, files: [], title: '' };
    const measure = machineDoors(input).measure;
    for (let i = 0; i < 5; i++) { await measure('mac', [mac]); clock += 300_000; }
    assert.equal(readFileSync(count, 'utf8').trim().split('\n').length, 3);
    // Remove the adapter to exercise the separate Windows runner.
    const { unlinkSync } = await import('node:fs');
    unlinkSync(adapter);
    for (let i = 0; i < 5; i++) { await measure('windows', [win]); clock += 300_000; }
    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    try {
      const messages = store.list('OP');
      assert.equal(messages.length, 2);
      assert(messages.some(m => m.body.includes(mac.key) && m.body.includes('Reason: no-result') && m.needsAck), JSON.stringify(messages.map(m => m.body)));
      assert(messages.some(m => m.body.includes(`43/${head}`) && m.body.includes('Reason: no-tests') && m.needsAck), JSON.stringify(messages.map(m => m.body)));
    } finally { store.close(); }
    // A real process dies during its reserved final attempt. The next processes must
    // recover the handoff from that reservation, not repeat the device invocation.
    const recovery = join(root, 'recovery');
    mkdirSync(recovery);
    const recoveryCount = join(recovery, 'calls');
    const recoveryAdapter = join(recovery, policy.adapter);
    writeFileSync(recoveryAdapter, `#!/bin/sh\necho attempt >> '${recoveryCount}'\nif [ "$(wc -l < '${recoveryCount}')" -eq 3 ]; then kill -9 "$PPID"; fi\necho '{}'\n`);
    chmodSync(recoveryAdapter, 0o755);
    const recoveredItem = { ...mac, key: `mac/44/${head}`, number: 44 };
    const recoveredMeasure = machineDoors({ ...input, root: recovery }).measure;
    await recoveredMeasure('mac', [recoveredItem]); clock += 300_000;
    await recoveredMeasure('mac', [recoveredItem]); clock += 300_000;
    const worker = join(recovery, 'worker.ts');
    const module = pathToFileURL(join(process.cwd(), 'src/land-graph/machine-live.ts')).href;
    writeFileSync(worker, `import { machineDoors } from ${JSON.stringify(module)};\n` +
      `await machineDoors({ root: ${JSON.stringify(recovery)}, repo: ${JSON.stringify(process.cwd())}, now: () => ${clock} }).measure('mac', [${JSON.stringify(recoveredItem)}]);\n`);
    const child = () => Bun.spawn([process.execPath, worker], { stdout: 'pipe', stderr: 'pipe' });
    const cut = child();
    assert.notEqual(await cut.exited, 0, 'the worker must really be cut during the final attempt');
    assert.equal(readFileSync(recoveryCount, 'utf8').trim().split('\n').length, 3);
    const first = child(), second = child();
    assert.deepEqual(await Promise.all([first.exited, second.exited]), [0, 0]);
    // The losing process may have observed the lock; another tick must still converge.
    await recoveredMeasure('mac', [recoveredItem]);
    assert.equal(readFileSync(recoveryCount, 'utf8').trim().split('\n').length, 3);
    const list = await simCli(['msg', 'list', '--to', 'OP', '--json'], {
      mode: 'spawn', stateRoot: recovery, allowPaths: [['msg', 'list']], timeoutMs: 60_000,
    });
    assert.equal(list.exitCode, 0, list.stderr);
    const delivered = JSON.parse(list.stdout) as { id: number; body: string; needsAck: boolean }[];
    assert.equal(delivered.length, 1);
    assert(delivered[0]!.body.includes(recoveredItem.key));
    assert(delivered[0]!.body.includes('Reason: interrupted'));
    assert.equal(delivered[0]!.needsAck, true);
    const ack = await simCli(['msg', 'ack', '--to', 'OP', '--id', String(delivered[0]!.id), '--json'], {
      mode: 'spawn', stateRoot: recovery, allowPaths: [['msg', 'ack']], timeoutMs: 60_000,
    });
    assert.equal(ack.exitCode, 0, ack.stderr);
    const afterAck = await simCli(['msg', 'list', '--to', 'OP', '--json'], {
      mode: 'spawn', stateRoot: recovery, allowPaths: [['msg', 'list']], timeoutMs: 60_000,
    });
    assert.equal(afterAck.exitCode, 0, afterAck.stderr);
    assert.deepEqual(JSON.parse(afterAck.stdout), []);
    await recoveredMeasure('mac', [recoveredItem]);
    const history = await simCli(['msg', 'list', '--to', 'OP', '--all', '--json'], {
      mode: 'spawn', stateRoot: recovery, allowPaths: [['msg', 'list']], timeoutMs: 60_000,
    });
    assert.equal(history.exitCode, 0, history.stderr);
    assert.equal(JSON.parse(history.stdout).length, 1);

    // A failed mail write after the Windows journal append must be retried without
    // executing the item again once the operator inbox becomes available.
    const winRoot = join(root, 'win-recovery');
    mkdirSync(winRoot);
    writeFileSync(join(winRoot, 'msg'), 'unavailable');
    const winMeasure = machineDoors({ ...input, root: winRoot }).measure;
    await winMeasure('windows', [win]); clock += 300_000;
    await winMeasure('windows', [win]); clock += 300_000;
    await assert.rejects(() => winMeasure('windows', [win]));
    rmSync(join(winRoot, 'msg'));
    await winMeasure('windows', [win]);
    await winMeasure('windows', [win]);
    assert.deepEqual(readFileSync(runnerJournal(winRoot), 'utf8').trim().split('\n').map(line => JSON.parse(line).attempt), [1, 2, 3]);
    const winStore = openMsgStore(join(winRoot, 'msg', 'messages.db'));
    try {
      const received = winStore.list('OP');
      assert.equal(received.length, 1);
      assert(received[0]!.body.includes('Reason: no-tests'));
    } finally { winStore.close(); }
    ctx.recorder.event('machine-retry-handoff', { adapterAttempts: 3, operatorRequests: 2, recoveredRequests: 1 });
    return { ok: true };
  },
}];
