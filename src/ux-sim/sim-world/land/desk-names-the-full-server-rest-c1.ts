import { Command } from 'commander';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerJobCommands } from '../../../kit/gate-desk/cli.js';
import { liveDeskStore, loadJobKinds, capacityLedgerPath } from '../../../kit/gate-desk/live.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { liveLaneHosts } from '../../../kit/stage-slots/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scenario: SimWorldScenario = {
  id: 'DESK-NAMES-THE-FULL-SERVER-REST-C1', title: 'Desk names every full fitting server',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'desk-fixture'), ledger = join(root, 'world.jsonl'), now = Date.now();
    const keys = ['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY', 'RESOURCE_FACTS_CLOSED_WORLD'];
    const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
    const override = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; process.env.RESOURCE_FACTS_LEDGER = ledger;
    process.env.RESOURCE_FACTS_POLICY = join(root, 'resource-policy.json'); process.env.RESOURCE_FACTS_CLOSED_WORLD = '1';
    try {
      mkdirSync(root, { recursive: true });
      writeFileSync(process.env.RESOURCE_FACTS_POLICY!, JSON.stringify({ hosts: { 'server-a': { roles: ['gate'] }, 'server-b': { roles: ['gate'] } } }));
      for (const host of ['server-a', 'server-b']) writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'sim' }, { ledgerPath: ledger, now: new Date(now) });
      const store = liveDeskStore(root), kinds = loadJobKinds();
      for (const [host, count] of [['server-a', 2], ['server-b', 2]] as const) for (let i = 0; i < count; i++) {
        const job = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: String(host === 'server-a' ? i + 10 : i + 20), head: String(i + 1).repeat(40) } }, now).job;
        store.write({ ...job, status: 'running', host, startedAt: new Date(now).toISOString() });
      }
      submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '99', head: 'a'.repeat(40) } }, now);
      mkdirSync(join(root, 'gate-desk'), { recursive: true });
      writeFileSync(capacityLedgerPath(root), JSON.stringify({ v: 1, id: 'room', type: 'room', at: new Date(now).toISOString(), by: 'GUARDIAN', why: 'sim', lanes: { pregate: ['server-a', 'server-b'].map(host => ({ host, slots: 2, freeSlots: 2, leaseId: host, grantedAt: new Date(now).toISOString(), expiresAt: null })) } }) + '\n');
      let output = ''; const original = process.stdout.write;
      try {
        process.stdout.write = ((chunk: string | Uint8Array) => { output += String(chunk); return true; }) as typeof process.stdout.write;
        const program = new Command(); registerJobCommands(program); await program.parseAsync(['node', 'eln', 'job', 'dispatch']);
      } finally { process.stdout.write = original; }
      ctx.recorder.event('desk-answer', { output });
      if (!output.includes('server-a busy (2 slots; 2/2 used)') || !output.includes('server-b busy (2 slots; 2/2 used)')) return simWorldFailure(`C1 expected both full hosts and counts, observed: ${output.trim()}`);
      if (!output.includes('launched 0 · reaped 0 · running 4 · queued pregate-light 1')) return simWorldFailure(`E1 expected the existing waiting behavior, observed: ${output.trim()}`);
      const dispatched = async () => {
        output = '';
        try {
          process.stdout.write = ((chunk: string | Uint8Array) => { output += String(chunk); return true; }) as typeof process.stdout.write;
          const program = new Command(); registerJobCommands(program); await program.parseAsync(['node', 'eln', 'job', 'dispatch']);
        } finally { process.stdout.write = original; }
        return output;
      };
      // One job file that cannot be read holds no other check (GATE-DESK-ONE-BAD-FILE-HOLDS-NOTHING): both servers are still named as full, nothing
      // is started, and the desk writes down which file it could not read. A second pass says the same.
      const invalidFiles = ['{broken', '{broken', '{}', JSON.stringify({ key: 'unknown-seat', kind: 'pregate-light', params: {}, status: 'running', queuedAt: new Date(now).toISOString() })];
      for (const invalid of invalidFiles) {
        writeFileSync(join(store.root, 'jobs', 'broken-seat.json'), invalid);
        await dispatched();
        ctx.recorder.event('unread-desk-answer', { invalid, output });
        if (!output.includes('server-a busy (2 slots; 2/2 used)') || !output.includes('server-b busy (2 slots; 2/2 used)') || output.split('\n').find(l => l.startsWith('pregate-light-'))?.includes('unread') || !output.includes('launched 0'))
          return simWorldFailure(`C1 expected both full servers beside an unreadable job file, observed: ${JSON.stringify(output)}`);
        const told = readFileSync(join(store.root, 'events.jsonl'), 'utf8').split('\n').filter(l => l.includes('"job-unreadable"') && l.includes('broken-seat.json'));
        if (!told.length) return simWorldFailure('the desk did not say which job file it could not read');
      }
      // A running job of a kind the desk does not know still takes its seat on the server.
      writeFileSync(join(store.root, 'jobs', 'broken-seat.json'), JSON.stringify({ key: 'broken-seat', kind: 'unknown', host: 'server-a', params: {}, status: 'running', queuedAt: new Date(now).toISOString() }));
      await dispatched();
      if (!/server-a busy \(2 slots; \d\/2 used\)/.test(output) || !output.includes('server-b busy (2 slots; 2/2 used)') || !output.includes('launched 0')) return simWorldFailure(`U1 a job of an unknown kind must not free its server, observed: ${JSON.stringify(output)}`);
      unlinkSync(join(store.root, 'jobs', 'broken-seat.json'));
      await dispatched();
      if (!output.includes('server-a busy (2 slots; 2/2 used)') || !output.includes('server-b busy (2 slots; 2/2 used)')) return simWorldFailure(`recovery expected full servers, observed: ${JSON.stringify(output)}`);
      for (const invalid of ['{broken\n', JSON.stringify({ v: 1, type: 'room', at: new Date(now).toISOString(), lanes: { pregate: [{ host: 'server-a', slots: 2, freeSlots: 'unknown' }] } }) + '\n', null]) {
        if (invalid === null) { unlinkSync(capacityLedgerPath(root)); mkdirSync(capacityLedgerPath(root)); }
        else writeFileSync(capacityLedgerPath(root), invalid);
        output = '';
        try {
          process.stdout.write = ((chunk: string | Uint8Array) => { output += String(chunk); return true; }) as typeof process.stdout.write;
          const program = new Command(); registerJobCommands(program); await program.parseAsync(['node', 'eln', 'job', 'dispatch']);
        } finally { process.stdout.write = original; }
        // The desk names each server of the lane as unread when it knows them (GATE-DESK-ONE-BAD-FILE-HOLDS-NOTHING), else «server seats unread».
        // The desk names every server of the lane as unread (GATE-DESK-ONE-BAD-FILE-HOLDS-NOTHING), and «server seats unread» when it knows none.
        // The lane's servers are read with the same product reader the desk uses, so one missing or busy server is red.
        const laneHosts = [...new Set(liveLaneHosts('pregate', Date.now()).map(h => h.host))].sort();
        const said = output.split('\n').find(l => / unread(,|$)/.test(l))?.split(' · ').at(-1)?.split(', ') ?? [];
        const named = said.map(entry => entry.replace(/ unread$/, '')).sort();
        const allUnread = said.length > 0 && said.every(entry => entry.endsWith(' unread'));
        const expected = ['server-a', 'server-b'];
        const right = JSON.stringify(laneHosts) === JSON.stringify(expected) && allUnread && JSON.stringify(named) === JSON.stringify(expected);
        if (!right || output.includes('server-a busy') || !output.includes('launched 0')) return simWorldFailure(`invalid room ledger expected unread seats, observed: ${JSON.stringify(output)}`);
        if (invalid === null) rmSync(capacityLedgerPath(root), { recursive: true });
      }
      return { ok: true };
    } finally { if (override) setElanousConfigDir(override, source); else resetElanousConfigDir(); for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } }
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [scenario, { ...scenario, id: 'DESK-NAMES-THE-FULL-SERVER-REST-E1-UNREAD-COVERAGE' }];
