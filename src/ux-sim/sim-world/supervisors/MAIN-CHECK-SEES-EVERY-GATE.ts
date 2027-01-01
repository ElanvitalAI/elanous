// Synthetic guardian events enter the shipped main verifier and gate placement path.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { mainVerifier } from '../../../land-graph/train/live.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { missionFact } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-CHECK-SEES-EVERY-GATE',
  title: 'Main checks find another gate when disk queues block hosts',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'main-check-gates');
    mkdirSync(root, { recursive: true });
    const bootstrap = join(root, 'bootstrap.ts');
    const output = join(root, 'observation.json');
    writeFileSync(bootstrap, `import { plugin } from 'bun';
import { readFileSync, writeFileSync } from 'node:fs';
const calls = [];
globalThis.__sceneRemote = async (cmd, args) => { calls.push({cmd, args}); return {rc: 0, out: 'RATCHET_OK'}; };
plugin({ name: 'synthetic-remote', setup(b) { b.onLoad({ filter: /land-graph\\/train\\/live\\.ts$/ }, ({path}) => {
 const source = readFileSync(path, 'utf8');
 const from = 'execute: async (...args) => measured = await sh(...args)';
 if (!source.includes(from)) throw new Error('remote boundary not found');
 return {loader: 'ts', contents: source.replace(from, 'execute: async (...args) => measured = await globalThis.__sceneRemote(...args)')};
}); }});
const { drive } = await import(${JSON.stringify(import.meta.path)});
const result = await drive(${JSON.stringify(join(root, 'open'))}, false);
const firstCalls = calls.splice(0);
const lessResult = await drive(${JSON.stringify(join(root, 'less'))}, true);
writeFileSync(${JSON.stringify(output)}, JSON.stringify({result, calls: firstCalls, lessResult, lessCalls: calls}));
`);
    const child = Bun.spawn([process.execPath, bootstrap], { stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, rc] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (rc !== 0) return simWorldFailure('synthetic verifier failed', `rc=${rc} stdout=${stdout} stderr=${stderr}`);
    const observed = JSON.parse(readFileSync(output, 'utf8'));
    ctx.recorder.event('main-check-placement', observed);
    if (observed.result.chosen !== 'fixed-b') return simWorldFailure('main check chooses fixed-b when two gates are stopped by disk queue', JSON.stringify(observed));
    if (observed.calls.length !== 1 || observed.calls[0].args[observed.calls[0].args.indexOf('--hosts') + 1] !== 'fixed-b') return simWorldFailure('remote check runs on fixed-b', JSON.stringify(observed));
    if (observed.result.rc !== 0 || observed.result.out !== 'RATCHET_OK') return simWorldFailure('main check returns the remote result', JSON.stringify(observed));
    if (observed.lessResult.chosen !== 'fixed-b' || observed.lessResult.rc !== 0 || observed.lessResult.out !== 'RATCHET_OK' || observed.lessCalls.length !== 1 || observed.lessCalls[0].args[observed.lessCalls[0].args.indexOf('--hosts') + 1] !== 'fixed-b') return simWorldFailure('main check runs on the gate asked to take less work', JSON.stringify(observed));
    return { ok: true };
  },
}];

// Called in a separate process so the synthetic subprocess boundary cannot affect other scenes.
export async function drive(root: string, less: boolean) {
    const keys = ['RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY'] as const;
    const previous = keys.map(k => process.env[k]);
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'world.jsonl');
    process.env.RESOURCE_FACTS_POLICY = join(root, 'policy.json');
    try {
      mkdirSync(root, { recursive: true });
      const now = Date.now(), at = new Date(now).toISOString();
      const hosts = ['local', 'fixed-a', 'fixed-b'];
      recordWorldEvents(hosts.map((host, i) => {
        const f = missionFact(host, now, false);
        const readiness = { ...f.readiness!, passed: [...(f.readiness?.passed ?? []), 'bun', 'node', 'git', 'repo', 'node_modules', 'ssh', 'tailnet', 'disk', 'memory', 'clock', 'gate_mirror', 'build_smoke', 'userns', 'tsc_slot', 'root_disk', 'root_scratch', 'data_disk', 'unheld', 'gate_role', 'gate_runtime', 'tailnet_name', 'hq_harvest', 'brain_auth'] };
        return { event: 'world-actor' as const, at, by: 'loop:guardian', actor: { id: `host:${host}`, kind: 'host' as const, mode: 'owner' as const, registered: true, host,
          meta: { ...(host === 'local' ? { roles: ['gate', 'test-shard'], tags: ['role:gate', 'role:test-shard'] } : {}),
            ...(i < 2 || less ? { roomHold: { stage: i < 2 ? 'stop' : 'less', stops: ['tsc', 'pregate'], until: new Date(now + 3_600_000).toISOString(), why: 'disk queue' } } : {}),
            paid: host !== 'local', health: 'healthy', ncpu: 8, load1: 1, factsAt: at, memAvailGb: 58, diskFreeMb: 120_000, readiness, capability: f.capability } } };
      }), process.env.RESOURCE_FACTS_LEDGER);
      writeFileSync(process.env.RESOURCE_FACTS_POLICY, JSON.stringify({ hosts: Object.fromEntries(['fixed-a', 'fixed-b'].map(h => [h, { paid: true, paidApproved: true, preemptible: false, roles: ['gate', 'test-shard'] }])) }));
      resetResourceFactsCache();
      const result = await mainVerifier(root, [], process.cwd()).check('a'.repeat(40), 5000);
      const rows = readFileSync(join(deskRoot(root), 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const placements = rows.filter(row => row.ev === 'placement' && row.kind === 'ratchet');
      const chosen = placements.find(row => row.chosen !== null)?.chosen ?? null;
      return { chosen, ...result };
    } finally {
      keys.forEach((k, i) => { if (previous[i] === undefined) delete process.env[k]; else process.env[k] = previous[i]; });
      resetResourceFactsCache();
    }
}