import assert from 'node:assert/strict';
import { join } from 'node:path';
import { kitPorts } from '../../../kit/homeostasis/live.js';
import { runPlaybook } from '../../../kit/homeostasis/playbook.js';
import { openMsgStore, openMsgStoreReadOnly } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAC-FILE-WATCHER-MEMORY-ALERT',
  title: 'Mac file-event memory alert is sent once per excursion',
  async run(ctx) {
    const rows: Record<string, unknown>[] = [];
    const probes: string[] = [];
    const doors: string[] = [];
    const health: string[] = [];
    let gb: number | null = 9;
    const base = kitPorts(ctx.universeRoot);
    const ports = { ...base,
      hosts: () => [
        { host: 'mac', hq: false, tags: ['os:macos'], health: 'healthy', note: null },
        { host: 'unreadable-mac', hq: false, tags: ['os:macos'], health: 'healthy', note: null },
        { host: 'linux', hq: false, tags: ['os:linux'], health: 'healthy', note: null },
      ],
      diskSpace: () => ({ totalGb: 1000, freeGb: 300 }),
      fileWatcherMemory: (host: string) => { probes.push(host); return host === 'mac' && gb !== null ? { gb, uptime: 'up 4 days' } : null; },
      runDoor: (_host: string, argv: readonly string[]) => { doors.push(argv.join(' ')); return { ok: false, line: 'unexpected' }; },
      reap: () => { throw Error('unexpected termination'); },
      setHealth: (host: string, status: 'healthy' | 'unhealthy') => { health.push(`${host}:${status}`); return true; },
      row: (row: Record<string, unknown>) => rows.push(row),
      card: () => {},
    };
    const cycle = () => runPlaybook('graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml', null, ports,
      { owner: 'guardian', duty: 'disk-pressure', by: 'GUARDIAN', degraded: false, forbidArgv: [] });
    const mails = () => {
      const store = openMsgStoreReadOnly(join(ctx.universeRoot, 'msg', 'messages.db'));
      try { return store.db.query("SELECT recipient, body FROM msg_messages WHERE recipient = 'GUARDIAN' AND body LIKE '[File watcher memory]%'").all() as Array<{recipient: string; body: string}>; }
      finally { store.close(); }
    };
    openMsgStore(join(ctx.universeRoot, 'msg', 'messages.db')).close();
    let result = cycle();
    assert.equal(mails().length, 1);
    assert.equal(mails()[0]?.body, '[File watcher memory] mac: fseventsd top MEM 9.00 GB exceeds 8 GB. Uptime: up 4 days');
    assert.equal(result.failed.includes('unreadable-mac:file-watcher-unreadable'), false);
    assert.equal(rows.some(row => row.kind === 'file-watcher-memory' && row.host === 'unreadable-mac' && row.outcome === 'unreadable'), true);
    assert.equal(rows.some(row => row.kind === 'playbook-done' && row.ok === true), true);
    cycle(); assert.equal(mails().length, 1);
    gb = null; cycle(); assert.equal(mails().length, 1);
    gb = 9; cycle(); assert.equal(mails().length, 1);
    gb = 8; cycle(); assert.equal(mails().length, 1);
    gb = 9; result = cycle(); assert.equal(mails().length, 2);
    assert.deepEqual(probes, Array(6).fill(['mac', 'unreadable-mac']).flat());
    assert.deepEqual(doors, []);
    assert.deepEqual(health, []);
    assert.equal(result.failed.includes('unreadable-mac:file-watcher-unreadable'), false);
    ctx.recorder.event('file-watcher-alert', { alerts: mails().length, probes, failed: result.failed });
    return { ok: true };
  },
}];
