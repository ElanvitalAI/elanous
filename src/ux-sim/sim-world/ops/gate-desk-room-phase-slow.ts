import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { latestSlotCapacityPolicy, readResourceLedger, resourceLedgerPath, slotLeaseRecords } from '../../../resource-ledger/resource-ledger.js';
import { roomViewMemoPath } from '../../../resource-ledger/room-view.js';
import type { SimWorldScenario } from '../types.js';

const hosts = Array.from({ length: 3 }, (_, i) => `worker-${i}`);
const line = (row: unknown) => JSON.stringify(row) + '\n';

// Independent oracle. Each unmeasured worker contributes at most one slot.
function fullRoom(path: string, now: number) {
  const events = readResourceLedger(path);
  const leases = slotLeaseRecords(events);
  return hosts.filter(host => {
    const cap = latestSlotCapacityPolicy(events, 'host', host)!.capacity;
    return cap > leases.filter(l => l.host === host && l.kind === 'host' && l.state === 'active' && Date.parse(l.expiresAt!) > now).length;
  }).length;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-DESK-ROOM-PHASE-SLOW-PROOF',
  title: 'Fresh scale ticks reuse the room view and observe grants, releases and replacement',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'room');
    const path = resourceLedgerPath(root);
    const policy = join(root, 'facts.json');
    const memo = roomViewMemoPath(path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(policy, JSON.stringify({ hosts: Object.fromEntries(hosts.map(h => [h, { roles: ['gate'], health: 'healthy' }])) }));
    const now = Date.now();
    const at = new Date(now).toISOString();
    const capacity = (host: string, value: number) => line({ event: 'slot-capacity-policy', at, writer: 'RES',
      policy: { kind: 'host', host, capacity: value } });
    const grant = (host: string, requestId: string) => {
      const common = { kind: 'host', host, runId: requestId, consumer: 'test' };
      return line({ event: 'lease.requested', at, requestId, request: { ...common, requestId, purpose: 'gate', ttlMs: 60_000 } })
        + line({ event: 'lease.granted', at, ...common, leaseId: 'slot:host:' + requestId, expiresAt: new Date(now + 60_000).toISOString() });
    };
    const active = hosts.map(h => grant(h, h)).join('');
    const policies = hosts.map(h => capacity(h, 2)).join('');
    // 600,000 rows including six lease transitions. Repeated policy history must not fill the memo.
    writeFileSync(path, active);
    for (let i = 0; i < 199; i++) appendFileSync(path, policies.repeat(1000));
    appendFileSync(path, policies.repeat(998));
    const live = resolve(import.meta.dir, '../../../kit/gate-desk/live.ts');
    // The tick runs with counted file reads. A tick that reuses the view reads the end of the ledger only, whatever its size.
    const tailBytes = 16 * 1024;
    const tick = (step: string, expected: number, reuse: boolean) => {
      ctx.recorder.step(step);
      const before = reuse && statSync(memo).ino;
      const child = spawnSync(process.execPath, ['-e', `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
        const ledger = process.env.RESOURCE_FACTS_LEDGER, open = new Set(); let read = 0;
        const { openSync, closeSync, readSync, readFileSync } = fs;
        fs.openSync = (p, ...a) => { const fd = openSync(p, ...a); if (String(p) === ledger) open.add(fd); return fd; };
        fs.closeSync = fd => { open.delete(fd); return closeSync(fd); };
        fs.readSync = (fd, ...a) => { const n = readSync(fd, ...a); if (open.has(fd)) read += n; return n; };
        fs.readFileSync = (p, ...a) => { const out = readFileSync(p, ...a); if (String(p) === ledger || open.has(p)) read += Buffer.byteLength(out); return out; };
        syncBuiltinESMExports();
        const { liveScaleTick } = await import(${JSON.stringify(live)});
        liveScaleTick(process.env.ELANOUS_STATE_DIR, { nowMs: ${now} });
        fs.writeFileSync(process.env.ELANOUS_STATE_DIR + '/ledger-bytes', String(read));`], {
        env: { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', RESOURCE_FACTS_LEDGER: path, RESOURCE_FACTS_POLICY: policy },
        encoding: 'utf8',
      });
      if (child.status !== 0) throw new Error(child.stderr || String(child.error ?? child.signal));
      const read = (file: string) => JSON.parse(readFileSync(join(root, 'gate-desk', file), 'utf8'));
      const progress = read('tick-progress.json');
      const scale = read('last-scale.json');
      const room = scale.lanes.find((l: { lane: string; kind?: string }) => l.lane === 'pregate' && !l.kind)?.room;
      const seconds = progress.phasesSec.room;
      const bytes = statSync(memo).size;
      const ledgerBytes = Number(readFileSync(join(root, 'ledger-bytes'), 'utf8')), whole = statSync(path).size;
      const detail = { step, room, expected, seconds, bytes, ledgerBytes, whole };
      ctx.recorder.event('desk.room', detail);
      if (progress.phase !== 'done' || seconds !== scale.budget.phasesSec.room || room !== expected ||
          ledgerBytes === 0 || (reuse ? ledgerBytes > tailBytes : ledgerBytes < whole) ||
          (reuse && (!(seconds <= 5) || before !== statSync(memo).ino))) throw new Error(JSON.stringify(detail));
    };
    const expected = fullRoom(path, now);
    if (expected !== hosts.length) throw new Error('Invalid lease fixture');
    tick('missing', expected, false);
    const saved = JSON.parse(readFileSync(memo, 'utf8'));
    if (saved.size !== statSync(path).size || saved.slotEvents.length !== hosts.length * 3) throw new Error('Unbounded policy history');
    tick('restart', expected, true);
    appendFileSync(path, grant(hosts[0]!, 'extra'));
    tick('grant', expected - 1, true);
    appendFileSync(path, line({ event: 'lease.released', at, leaseId: 'slot:host:extra', reason: 'done' }));
    tick('release', expected, true);
    const compact = active + policies + grant(hosts[1]!, 'other');
    writeFileSync(path + '.new', compact);
    renameSync(path + '.new', path);
    tick('compact', fullRoom(path, now), false);
    tick('rebuilt', expected - 1, true);
    writeFileSync(path, compact.replace(capacity(hosts[0]!, 2), capacity(hosts[0]!, 1)));
    tick('middle-rewrite', fullRoom(path, now), false);
    tick('reused-after-rewrite', expected - 2, true);
    return { ok: true };
  },
}];
