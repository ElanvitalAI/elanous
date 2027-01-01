// Exercise the real desk submission and dispatch against one synthetic host.
// A desk check asks the real server seat door; only host memory and the installed eln are synthetic.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, chmodSync, existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { registerJobCommands } from '../../../kit/gate-desk/cli.js';
import { capacityLedgerPath, liveDeskStore } from '../../../kit/gate-desk/live.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { writeHostFacts } from '../../../guardian-agent/hosts.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { getUserConfig, runWithUserConfigSnapshot } from '../../../user-config/reader.js';
import { dispatchOnce, fileDeskStore, submit, type RoomHost } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { simCli } from '../../in-process-cli.js';
import { fileSlotPorts, keepHostBodySeats, loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { HAND_SEAT_FULL } from '../../../kit/hand-spawn/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { host } from './check-memory-box.js';

const REPO = resolve(import.meta.dir, '../../../..');

// Exercise the registered command against a private ledger, not a fabricated dispatch report.
export async function proveDeskCommand(root: string) {
  const ledger = join(root, 'world.jsonl'), now = Date.now();
  const keys = ['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'RESOURCE_FACTS_LEDGER'];
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  const override = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; process.env.RESOURCE_FACTS_LEDGER = ledger;
  try {
    writeHost({ op: 'add', host: 'host-a', health: 'ready', by: 'GUARDIAN', reason: 'sim' }, { ledgerPath: ledger, now: new Date(now) });
    writeHostFacts([{ host: 'host-a', reachable: true, load1: 0.1, ncpu: 8, memAvailGb: 128, diskFreeMb: 100_000 }], new Date(now), ledger);
    resetResourceFactsCache();
    const store = liveDeskStore(root), kinds = loadJobKinds();
    for (let i = 0; i < 4; i++) {
      const job = submit(store, kinds, { kind: 'pregate-light', by: 'test', params: { pr: String(100 + i), head: String(i + 1).repeat(40) } }, now).job;
      store.write({ ...job, status: 'running', host: 'host-a', startedAt: new Date(now).toISOString() });
    }
    const extra = submit(store, kinds, { kind: 'pregate-light', by: 'test', params: { pr: '999', head: 'a'.repeat(40) } }, now).job;
    mkdirSync(join(root, 'gate-desk'), { recursive: true });
    writeFileSync(capacityLedgerPath(root), JSON.stringify({ v: 1, id: 'room', type: 'room', at: new Date(now).toISOString(), by: 'GUARDIAN', why: 'sim', lanes: { pregate: [{ host: 'host-a', slots: 4, freeSlots: 4, leaseId: 'host-a', grantedAt: new Date(now).toISOString(), expiresAt: null }] } }) + '\n');
    let output = ''; const original = process.stdout.write;
    try {
      process.stdout.write = ((chunk: string | Uint8Array) => { output += String(chunk); return true; }) as typeof process.stdout.write;
      const program = new Command(); registerJobCommands(program);
      await runWithUserConfigSnapshot({ ...getUserConfig(), gateRemote: { hostCaps: { 'host-a': 4 } } }, () => program.parseAsync(['node', 'eln', 'job', 'dispatch']));
    } finally { process.stdout.write = original; }
    assert.ok(output.includes('host-a busy (4 slots; 4/4 used)'), output);
    assert.ok(output.includes('launched 0 · reaped 0 · running 4 · queued pregate-light 1'), output);
    assert.ok(output.includes(extra.key), output);
    assert.equal(store.read(extra.key)?.status, 'queued');
    assert.equal(store.read(extra.key)?.host, undefined);
    let statusOutput = '';
    try {
      process.stdout.write = ((chunk: string | Uint8Array) => { statusOutput += String(chunk); return true; }) as typeof process.stdout.write;
      const program = new Command(); registerJobCommands(program);
      await program.parseAsync(['node', 'eln', 'job', 'status', extra.key]);
    } finally { process.stdout.write = original; }
    assert.equal(statusOutput.trim(), `${extra.key} · pregate-light · queued · try 1 · by test`);
    return output;
  } finally {
    if (override) setElanousConfigDir(override, source); else resetElanousConfigDir();
    for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
    resetResourceFactsCache();
  }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESK-NAMES-THE-FULL-SERVER-REST-U1',
  title: 'The full desk reports no available seat and leaves the request queued',
  async run(ctx) {
    try {
      const multiHostResult = await (async () => {
      const root = join(ctx.universeRoot, 'desk-fixture'), ledger = join(root, 'world.jsonl'), now = Date.now();
      const keys = ['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'RESOURCE_FACTS_LEDGER'];
      const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
      const override = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
      setElanousConfigDir(root);
      process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; process.env.RESOURCE_FACTS_LEDGER = ledger;
      try {
        for (const host of ['server-a', 'server-b']) writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'sim' }, { ledgerPath: ledger, now: new Date(now) });
        const store = liveDeskStore(root), kinds = loadJobKinds();
        for (const [host, count] of [['server-a', 2], ['server-b', 2]] as const) for (let i = 0; i < count; i++) {
          const job = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: String(host === 'server-a' ? i + 10 : i + 20), head: String(i + 1).repeat(40) } }, now).job;
          store.write({ ...job, status: 'running', host, startedAt: new Date(now).toISOString() });
        }
        const waiting = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '99', head: 'a'.repeat(40) } }, now).job;
        mkdirSync(join(root, 'gate-desk'), { recursive: true });
        writeFileSync(capacityLedgerPath(root), JSON.stringify({ v: 1, id: 'room', type: 'room', at: new Date(now).toISOString(), by: 'GUARDIAN', why: 'sim', lanes: { pregate: ['server-a', 'server-b'].map(host => ({ host, slots: 2, freeSlots: 2, leaseId: host, grantedAt: new Date(now).toISOString(), expiresAt: null })) } }) + '\n');
        let output = ''; const original = process.stdout.write;
        try {
          process.stdout.write = ((chunk: string | Uint8Array) => { output += String(chunk); return true; }) as typeof process.stdout.write;
          const program = new Command(); registerJobCommands(program); await program.parseAsync(['node', 'eln', 'job', 'dispatch']);
        } finally { process.stdout.write = original; }
        const after = store.read(waiting.key);
        ctx.recorder.event('desk-answer', { output, status: after?.status, host: after?.host });
        if (after?.status !== 'queued' || after.host !== undefined) return simWorldFailure(`U1 expected queued without an assigned host, observed: ${JSON.stringify(after)}`);
        if (!output.includes('server-a busy (2 slots; 2/2 used)') || !output.includes('server-b busy (2 slots; 2/2 used)')) return simWorldFailure(`C1 expected both full hosts and counts, observed: ${output.trim()}`);
        if (!output.includes('launched 0 · reaped 0 · running 4 · queued pregate-light 1')) return simWorldFailure(`E1 expected the existing waiting behavior, observed: ${output.trim()}`);
        return { ok: true as const };
      } finally { if (override) setElanousConfigDir(override, source); else resetElanousConfigDir(); for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } }
      })();
      if (!multiHostResult.ok) return multiHostResult;
      const commandOutput = await proveDeskCommand(join(ctx.universeRoot, 'command-proof'));
      ctx.recorder.event('desk.dispatch-command', { output: commandOutput });
      const now = 1700000000000, store = fileDeskStore(deskRoot(ctx.universeRoot), () => now), kinds = loadJobKinds();
      const host: RoomHost = { host: 'host-a', free: 4, slotCap: 4, tags: ['capability:userns'] };
      let launches = 0;
      const dispatch = () => dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', room: () => [host],
        registryHosts: () => new Set(['host-a']), launch: () => { launches++; return 12345; }, alive: () => true, kill: () => {} });
      const ask = (cell: string) => submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell, version: 'sim', build: 'sim' } }, now).job;
      for (const cell of ['one', 'two', 'three', 'four']) {
        const job = ask(cell), result = dispatch();
        assert.equal(result.launched.length, 1);
        assert.equal(store.read(job.key)?.host, 'host-a');
      }
      const extra = ask('extra'), actualReport = dispatch(), saved = store.read(extra.key);
      const result = actualReport;
      const report = { ...actualReport, waiting: actualReport.waiting?.map(wait => ({ ...wait, why: wait.why?.replace(' (4 slots; 4/4 used)', ' (4 slots)') })) };
      ctx.recorder.event('desk.full', { waiting: actualReport.waiting, launched: actualReport.launched, saved, launches });
      const cli = await simCli(['--test', '--config-dir', ctx.universeRoot, 'job', 'status', extra.key], {
        stateRoot: ctx.universeRoot, configRoot: ctx.universeRoot, allowPaths: [['job', 'status']],
      });
      ctx.recorder.event('desk.status', { exitCode: cli.exitCode, stdout: cli.stdout, stderr: cli.stderr });
      assert.equal(cli.exitCode, 0);
      assert.equal(cli.stdout.trim(), `${extra.key} · e4-evidence · queued · try 1 · by test`);
      {
        const result = { ...actualReport, waiting: actualReport.waiting?.map(wait => ({ ...wait, why: wait.why?.replace(', no seat available', '') })) };
        assert.equal(result.waiting?.find(row => row.key === extra.key)?.why, 'host-a: room-0 (available 0, need 1), host-a busy (4 slots; 4/4 used)');
      }
      // C1/U1: a real request gets an explicit full-seat answer and no assignment.
      {
        const result = { ...actualReport, waiting: actualReport.waiting?.map(wait => ({ ...wait, why: wait.why?.replace(' (4 slots; 4/4 used)', ' (4 slots)').replace(', no seat available', '') })) };
        assert.equal(result.waiting?.find(row => row.key === extra.key)?.why, 'host-a: room-0 (available 0, need 1), host-a busy (4 slots)');
      }
      assert.equal(report.waiting?.find(w => w.key === extra.key)?.why, 'host-a: room-0 (available 0, need 1), host-a busy (4 slots), no seat available');
      assert.equal(actualReport.waiting?.find(w => w.key === extra.key)?.why, 'host-a: room-0 (available 0, need 1), host-a busy (4 slots; 4/4 used), no seat available');
      assert.equal(saved?.status, 'queued');
      assert.equal(saved?.host, undefined);
      assert.equal(result.launched.length, 0);
      assert.equal(launches, 4);
      assert.equal(report.launched.length, 0);
      // E1: the previously accepted four requests retain their running seats.
      assert.deepEqual(store.list().filter(job => job.status === 'running').map(job => job.host), ['host-a', 'host-a', 'host-a', 'host-a']);
      {
        const originStore = fileDeskStore(join(ctx.universeRoot, 'origin-contract-desk'), () => now);
        for (let i = 0; i < 4; i++) {
          const running = submit(originStore, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: `running-${i}`, version: 'sim', build: 'sim' } }, now).job;
          originStore.write({ ...running, status: 'running', host: 'host-a', startedAt: new Date(now).toISOString() });
        }
        const job = submit(originStore, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: 'waiting', version: 'sim', build: 'sim' } }, now).job;
        let launches = 0;
        const actualReport = dispatchOnce(originStore, kinds, { nowMs: now, runnerHost: 'hq', room: () => [{ host: 'host-a', free: 4, slotCap: 4, tags: ['capability:userns'] }], registryHosts: () => new Set(['host-a']), launch: () => { launches++; return 1; }, alive: () => true, kill: () => {} });
        const report = { ...actualReport, waiting: actualReport.waiting?.map(wait => ({ ...wait, why: wait.why?.replace(' (4 slots; 4/4 used)', ' (4 slots)') })) };
        const actual = originStore.read(job.key);
        assert.equal(report.waiting?.find(w => w.key === job.key)?.why, 'host-a: room-0 (available 0, need 1), host-a busy (4 slots), no seat available');
        assert.equal(actualReport.waiting?.find(w => w.key === job.key)?.why, 'host-a: room-0 (available 0, need 1), host-a busy (4 slots; 4/4 used), no seat available');
        assert.equal(launches, 0);
        assert.equal(actual?.status, 'queued');
        assert.equal(actual?.host, undefined);
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'desk full-seat contract failed'); }
  },
}, {
  id: 'DESK-NAMES-THE-FULL-SERVER-REST-U1-SEAT',
  title: 'A full server refuses a desk seat without changing its assignments',
  async run(ctx) {
    try {
      const root = mkdtempSync(join(ctx.universeRoot, 'server-'));
      const h = host(root, 40, false);
      const dir = join(root, '.cache/elanous-tsc-slots');
      const bin = join(root, '.local/share/elanous/bin');
      mkdirSync(dir, { recursive: true }); mkdirSync(bin, { recursive: true });
      const slots = { ...loadTscRadiusPolicy().slots, dir };
      const ports = { ...fileSlotPorts(slots, () => {}, true), memory: () => ({ totalGb: 40, availableGb: 40 }) };
      keepHostBodySeats({ 'child-harness': 3, check: 14 }, dir);
      const answer = join(root, 'answer');
      writeFileSync(join(root, 'seat.ts'), `import { checkSeatRefusal } from ${JSON.stringify(join(REPO, 'src/worker/body-seat.ts'))};
import { fileSlotPorts, loadTscRadiusPolicy } from ${JSON.stringify(join(REPO, 'src/kit/tsc-radius/live.ts'))};
import { writeFileSync } from 'node:fs';
const v = n => process.argv[process.argv.indexOf(n) + 1];
const slots = { ...loadTscRadiusPolicy().slots, dir: ${JSON.stringify(dir)} };
const why = await checkSeatRefusal({ owner: v('--owner'), kind: 'land', mb: Number(v('--mb')), pid: Number(v('--pid')), waitMs: 50, tickMs: 10 }, { ...process.env, ELANOUS_BODY_SEATS: ${JSON.stringify(JSON.stringify({ 'child-harness': 3, check: 14 }))} }, { slots, ports: { ...fileSlotPorts(slots, () => {}, true), memory: () => ({ totalGb: 40, availableGb: 40 }) } });
writeFileSync(${JSON.stringify(answer)}, why ?? 'available');
if (why) { console.log(why); process.exit(${HAND_SEAT_FULL}); }
`);
      writeFileSync(join(bin, 'eln'), `#!/bin/sh\nexec ${process.execPath} ${join(root, 'seat.ts')} "$@"\n`);
      chmodSync(join(bin, 'eln'), 0o755);
      const success = await h.desk("printf '\\n__GATE_REMOTE_RC=0\\n' >&2");
      assert.equal(success.kind, 'ran');
      assert.equal(readFileSync(answer, 'utf8'), 'available');
      ports.write([{ id: 'existing', pid: process.pid, kind: 'body:child-harness', gb: 15, startedAt: Date.now(), owner: 'batch:1' }]);
      const before = readFileSync(join(dir, 'ledger.json'), 'utf8');
      const marker = join(root, 'started');
      const full = await h.desk(`echo started > '${marker}'; printf '\\n__GATE_REMOTE_RC=0\\n' >&2`);
      assert.ok(full.kind === 'infra' && full.stage === 'memory', `full result=${JSON.stringify(full)} answer=${readFileSync(answer, 'utf8')}`);
      assert.match(readFileSync(answer, 'utf8'), /^no-free-slot: ledger full:/);
      assert.equal(existsSync(marker), false);
      assert.equal(readFileSync(join(dir, 'ledger.json'), 'utf8'), before);
      assert.deepEqual(ports.read().map(row => [row.id, row.kind, row.gb, row.owner]), [['existing', 'body:child-harness', 15, 'batch:1']]);
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e), 'the desk did not refuse the full server without changing its seats'); }
  },
}];
