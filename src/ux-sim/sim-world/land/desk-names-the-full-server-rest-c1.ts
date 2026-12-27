import { Command } from 'commander';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerJobCommands } from '../../../kit/gate-desk/cli.js';
import { liveDeskStore, loadJobKinds, capacityLedgerPath } from '../../../kit/gate-desk/live.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESK-NAMES-THE-FULL-SERVER-REST-C1', title: 'Desk names every full fitting server',
  async run(ctx) {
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
      return { ok: true };
    } finally { if (override) setElanousConfigDir(override, source); else resetElanousConfigDir(); for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } }
  },
}];
