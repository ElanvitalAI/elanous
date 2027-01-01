import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runOfficeJob, type OfficeHost } from './office-fanout-job.js';

test('office runs share a carrier reservation across processes and keep it after interruption', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-carrier-'));
  const entry = pathToFileURL(join(import.meta.dir, 'office-fanout-job.ts')).href;
  const defaults = pathToFileURL(join(import.meta.dir, '../kit/resource-facts/defaults.ts')).href;
  const child = `
    import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
    import { dirname, join } from 'node:path';
    import { spawnSync } from 'node:child_process';
    import { runOfficeJob } from ${JSON.stringify(entry)};
    import { DEFAULT_CLONE_STORAGE } from ${JSON.stringify(defaults)};
    const root = process.env.SCENE_ROOT, id = process.env.SCENE_ID, peer = process.env.SCENE_PEER;
    const home = join(root, 'home-' + id), state = join(root, 'state-' + id);
    mkdirSync(home, { recursive: true }); mkdirSync(state, { recursive: true });
    const ids = [id + '-1', id + '-2', id + '-3', id + '-4'];
    const shared = join(root, 'shared');
    const event = text => appendFileSync(join(root, 'events'), text + '\\n');
    if (peer) {
      writeFileSync(join(root, id + '.ready'), 'ready');
      const until = Date.now() + 10000;
      while (!existsSync(join(root, peer + '.ready'))) {
        if (Date.now() > until) throw Error('peer did not start');
        await new Promise(r => setTimeout(r, 10));
      }
    }
    const host = {
      owner: 'office-' + id, stateRoot: state,
      target: pc => ({ handle: pc.id, stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} }),
      ledger: async () => ids.map(id => ({ id, tags: ['office'] })),
      plan: async () => [{ layer: 'cim', task: 'Read', readOnly: true }], stopped: () => false,
      screenAdmission: async () => 'needs-human', remoteAct: async () => { throw Error('unexpected screen'); },
      subCaptain: async pc => {
        if (process.env.SCENE_HANG === 'yes') return await new Promise(() => {});
        await new Promise(r => setTimeout(r, 300));
        return { status: 'done', reason: 'Read', file: pc.id + '.txt' };
      },
      guests: {
        fits: () => 2, owned: () => true,
        lock: {
          run: args => ({ status: 0, stdout: 'ID: 00000000-0000-0000-0000-' + String(ids.indexOf(args[2]) + (id.charCodeAt(0) * 10)).padStart(12, '0') + '\\n' }),
          sh: cmd => {
            const result = spawnSync('sh', ['-c', cmd.replaceAll(dirname(DEFAULT_CLONE_STORAGE.places), shared)],
              { encoding: 'utf8', env: { ...process.env, HOME: home } });
            return { status: result.status, stdout: result.stdout ?? '' };
          }, dir: 'vm-locks', ttlSec: 60,
        },
        wake: async pc => { event('+ ' + pc.id); writeFileSync(join(root, id + '.started'), 'started'); return true; },
        sleep: async pc => { event('- ' + pc.id); return true; }, combine: async () => 'Combined',
      }, publish: async () => {},
    };
    const receipt = await runOfficeJob({ kind: 'office-fanout', targetTags: ['office'], task: 'Read' }, host, undefined, 2);
    process.stdout.write(JSON.stringify({ status: receipt.status, success: receipt.success, failures: receipt.failures,
      devices: receipt.deviceReceipts?.map(row => row.device) }));
  `;
  const launch = (id: string, peer = '', hang = false) => Bun.spawn([process.execPath, '-e', child], {
    env: { ...process.env, SCENE_ROOT: root, SCENE_ID: id, SCENE_PEER: peer, SCENE_HANG: hang ? 'yes' : 'no' },
    stdout: 'pipe', stderr: 'pipe',
  });
  const collect = async (p: ReturnType<typeof launch>) => {
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    expect({ code, err }).toEqual({ code: 0, err: '' });
    return JSON.parse(out) as { status: string; success: string[]; failures: { reason: string }[]; devices: string[] };
  };
  try {
    for (const [a, b] of [['a', 'b'], ['c', 'd']] as const) {
      const results = await Promise.all([collect(launch(a, b)), collect(launch(b, a))]);
      expect(results.map(r => r.devices.length)).toEqual([4, 4]);
      expect(results.filter(r => r.status === 'done').map(r => r.success.length)).toEqual([4]);
      const busy = results.find(r => r.status === 'needs-human');
      expect(busy?.failures.map(r => r.reason)).toEqual(['Carrier busy; not started', 'Carrier busy; not started', 'Carrier busy; not started', 'Carrier busy; not started']);
    }
    let active = 0, peak = 0;
    for (const row of readFileSync(join(root, 'events'), 'utf8').trim().split('\n')) {
      active += row.startsWith('+ ') ? 1 : -1;
      expect(active).toBeGreaterThanOrEqual(0);
      peak = Math.max(peak, active);
      expect(active).toBeLessThanOrEqual(2);
    }
    expect(active).toBe(0);
    expect(peak).toBe(2);

    const interrupted = launch('e', '', true);
    const until = Date.now() + 10000;
    while (!existsSync(join(root, 'e.started'))) {
      if (Date.now() > until) { interrupted.kill(); await interrupted.exited; throw Error('hanging run did not start'); }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    interrupted.kill();
    await interrupted.exited;
    const next = await collect(launch('f'));
    expect(next.status).toBe('needs-human');
    expect(next.devices.length).toBe(4);
    expect(next.failures.map(row => row.reason)).toEqual(['Carrier busy; not started', 'Carrier busy; not started', 'Carrier busy; not started', 'Carrier busy; not started']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('carrier admission fails closed on unreadable answers and reports release failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-carrier-errors-'));
  let wakes = 0;
  const host = (sh: NonNullable<OfficeHost['guests']>['lock']['sh']): OfficeHost => ({
    owner: 'carrier-errors', stateRoot: root,
    target: pc => ({ handle: pc.id, stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} }),
    ledger: async () => [{ id: 'PC 1', tags: ['office'] }],
    plan: async () => [{ layer: 'cim', task: 'Read', readOnly: true }], stopped: () => false,
    screenAdmission: async () => 'needs-human', remoteAct: async () => { throw Error('unexpected screen'); },
    subCaptain: async () => ({ status: 'done', reason: 'Read', file: 'result.txt' }),
    guests: {
      fits: () => 1, owned: () => true,
      lock: { run: () => ({ status: 0, stdout: 'ID: 00000000-0000-0000-0000-000000000001\n' }), sh, dir: 'vm-locks', ttlSec: 60 },
      wake: async () => { wakes++; return true; }, sleep: async () => true, combine: async () => 'Combined',
    }, publish: async () => {},
  });
  const job = { kind: 'office-fanout' as const, targetTags: ['office'], task: 'Read' };
  try {
    for (const sh of [() => ({ status: null, stdout: 'got' }), () => ({ status: 0, stdout: '' }), () => { throw Error('unreadable'); }]) {
      const receipt = await runOfficeJob(job, host(sh));
      expect(receipt.status).toBe('needs-human');
      expect(receipt.failures.map(row => row.reason)).toEqual(['Carrier reservation unavailable; not started']);
      expect(receipt.deviceReceipts?.map(row => row.device)).toEqual(['PC 1']);
    }
    expect(wakes).toBe(0);
    const receipt = await runOfficeJob(job, host(command => {
      if (command.includes('mkdir -p')) return { status: 0, stdout: 'got' };
      if (command.includes('/office-carrier')) return { status: null, stdout: '' };
      return { status: 0, stdout: '' };
    }));
    expect(wakes).toBe(1);
    expect(receipt.status).toBe('needs-human');
    expect(receipt.failures.map(row => [row.pc, row.reason])).toEqual([['Summary', 'Could not release carrier reservation']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
