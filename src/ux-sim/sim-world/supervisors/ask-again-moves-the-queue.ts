import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { Command } from 'commander';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { registerJobCommands } from '../../../kit/gate-desk/cli.js';
import { finish } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch } from '../../../kit/gate-desk/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

async function ask(pr: number, urgent = false): Promise<{ key: string; reused: boolean; status: string; params: Record<string, string> }> {
  const program = new Command().exitOverride();
  registerJobCommands(program);
  const output: string[] = [];
  const write = process.stdout.write;
  (process.stdout as unknown as { write: (chunk: string | Uint8Array) => boolean }).write = chunk => { output.push(String(chunk)); return true; };
  try {
    await program.parseAsync(['bun', 'eln', 'job', 'submit', '--kind', 'pregate-light', '--by', 'JUDGE',
      '--param', `pr=${pr}`, '--param', `head=${pr.toString(16).padStart(40, '0')}`, '--param', 'merged=true',
      ...(urgent ? ['--param', 'p0=1'] : []), '--json']);
  } finally { process.stdout.write = write; }
  return JSON.parse(output.join('').trim());
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ASK-AGAIN-MOVES-THE-QUEUE',
  title: 'An urgent re-ask moves the same waiting receipt to the front',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'desk');
    const keys = ['RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_SEAT_STATE', 'ELANOUS_PHASE_OFF'];
    const before = keys.map(k => [k, process.env[k]] as const);
    const previousConfig = getElanousConfigDirOverride(), previousSource = getElanousConfigDirOverrideSource();
    const ledger = join(root, 'world.sqlite');
    mkdirSync(root, { recursive: true });
    Object.assign(process.env, { RESOURCE_FACTS_LEDGER: ledger, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SEAT_STATE: join(root, 'seat'), ELANOUS_PHASE_OFF: '1' });
    setElanousConfigDir(root);
    try {
      const rel = relative(root, effectiveInstanceRoot());
      assert.ok(rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`)));
      const at = new Date().toISOString();
      recordWorldEvents([{ event: 'world-actor', by: 'GUARDIAN', at, actor: { id: 'vm:synthetic-gate', host: 'synthetic-gate', mode: 'owner', kind: 'vm', registered: true,
        meta: { paid: true, paidApproved: true, ncpu: 32, load1: 1, loadAt: at, memAvailGb: 128, diskFreeMb: 500_000, factsAt: at,
          registryHealth: 'ready', health: 'healthy', registryState: 'active', preemptible: false, tags: ['billing:on-demand', 'role:gate', 'capability:userns'] } } }] as Parameters<typeof recordWorldEvents>[0], ledger);
      resetResourceFactsCache();
      const store = liveDeskStore(root);
      await ask(10011); const first = await ask(10012); const waiting = await ask(10013);
      const plain = await ask(10013);
      assert.equal(plain.key, waiting.key);
      assert.equal(plain.params.p0, undefined);
      const urgent = await ask(10013, true);
      assert.deepEqual([urgent.key, urgent.reused, urgent.status, urgent.params.p0], [waiting.key, true, 'queued', '1']);
      assert.equal((await ask(10013, true)).key, waiting.key);
      const now = Date.now();
      const result = liveDispatch(root, now, { launch: () => process.pid, room: lane => lane === 'pregate' ? [{ host: 'synthetic-gate', free: 1 }] : [], sameHead: () => () => null });
      assert.deepEqual(result.launched.map(job => job.key), [waiting.key]);
      assert.equal(store.read(first.key)?.status, 'queued');
      assert.equal(store.list().length, 3);
      const running = await ask(10013);
      assert.equal(running.key, waiting.key);
      assert.equal(running.status, 'running');
      finish(store, waiting.key, 1, { rc: 0 }, now + 1);
      ctx.recorder.event('ask-again-moves-the-queue', { queued: 3, first: 10013, sameJob: urgent.key === waiting.key });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'urgent-reask'); }
    finally {
      if (previousConfig) setElanousConfigDir(previousConfig, previousSource); else resetElanousConfigDir();
      for (const [key, value] of before) if (value === undefined) delete process.env[key]; else process.env[key] = value;
      resetResourceFactsCache();
    }
  },
}];
