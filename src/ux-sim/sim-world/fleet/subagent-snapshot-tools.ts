// SUBAGENT-CAPSULE-SNAPSHOT-TOOLS: the live L1 door on a real git repository. Only the model reply is synthetic.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { createWorkerFleet, type FleetDriver } from '../../../worker/fleet.js';
import { loadBatchBodyKinds, loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { currentElanWorkdirFacts, resolveElanWorkdirContract, loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';
import { createSubagentCapsuleFleetDriver, liveSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { capsuleWorkspaceRows } from '../../../worker/capsule-snapshot-pool.js';
import { runSnapshotTool } from '../../../worker/capsule-snapshot-tools.js';
import type { SimWorldScenario } from '../types.js';

export const snapshotCases = ['live', 'refusals', 'no-lockfile'] as const;
type Case = typeof snapshotCases[number];
const PREFIX = 'ELANOUS_TEST_FAKE_LLM';

export async function snapshotToolsScene(root: string, name: Case, unbound = false, ordinaryVerify: boolean | 'write' = false, write = false) {
  const verify = Boolean(ordinaryVerify);
  const attack = write || ordinaryVerify === 'write';
  const previous = getTestStateRoot(); const state = join(root, 'state'); setTestStateRoot(state);
  const capture = join(root, 'requests.jsonl');
  const env: Record<string, string> = { ELANOUS_LLM_MODE: 'fake', [`${PREFIX}_RESPONSE`]: 'Review: src/a.ts exports needle-42.', [`${PREFIX}_CAPTURE`]: capture,
    // Keep the synthetic model occupied long enough for both real fleet jobs to overlap.
    [`${PREFIX}_DELAY_MS`]: '500', [`${PREFIX}_DELAY_WHEN`]: 'Verify the marker',
    [`${PREFIX}_TOOL_CALL`]: JSON.stringify(verify
      ? { when: 'Review the pinned snapshot using SnapshotRead', name: ordinaryVerify === 'write' ? 'Write' : 'SnapshotRead', args: ordinaryVerify === 'write' ? { file_path: 'src/a.ts', content: 'changed' } : { operation: attack ? 'write' : 'show', path: 'src/a.ts' } }
      : { when: 'Verify the marker', name: 'Grep', args: { pattern: 'needle-[0-9]+', path: 'src' } }),
    ...(verify ? { [`${PREFIX}_RESPONSE_RULES`]: JSON.stringify([{ when: 'Review the pinned snapshot using SnapshotRead', text: '{"verdict":"pass","findings":[]}' }]) } : {}) };
  const saved = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  const repo = join(root, 'repo'); mkdirSync(join(repo, 'src'), { recursive: true }); mkdirSync(join(repo, 'dep'));
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  writeFileSync(join(repo, 'dep', 'package.json'), '{"name":"dep","version":"1.0.0"}');
  writeFileSync(join(repo, 'package.json'), '{"name":"scene","dependencies":{"dep":"file:./dep"}}');
  writeFileSync(join(repo, '.gitignore'), 'node_modules\n');
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = "needle-42";\n');
  if (name !== 'no-lockfile') execFileSync('bun', ['install'], { cwd: repo, stdio: 'pipe' });
  git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-qm', 'base');
  git('init', '-q', '--bare', join(root, 'remote.git')); git('remote', 'add', 'origin', join(root, 'remote.git')); git('push', '-qu', 'origin', 'main');
  writeFileSync(join(repo, 'src', 'a.ts'), 'uncommitted needle-99\n');
  const store = new WorkerRegistryStore(':memory:');
  try {
    if (name === 'refusals') {
      writeFileSync(join(root, 'secret'), 'private needle-7'); symlinkSync(join(root, 'secret'), join(repo, 'src', 'link'));
      const call = (tool: string, args: Record<string, unknown>) => { try { return runSnapshotTool(repo, tool, args); } catch { return null; } };
      const refused = [call('Read', { file_path: '../secret' }), call('Read', { file_path: 'src/link' }), call('Read', { file_path: join(root, 'secret') }),
        call('ListDir', { path: '..' }), call('Glob', { pattern: '*', path: '..' }), call('Grep', { pattern: 'needle', path: '../secret' }),
        call('Grep', { pattern: 'needle', path: '--files' }), call('Write', { file_path: 'src/a.ts', content: 'x' }), call('Bash', { command: 'true' })];
      const marker = join(root, 'ran'); const pre = join(root, 'pre.sh'); writeFileSync(pre, `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
      call('Grep', { pattern: `--pre=${pre}`, path: 'src' }); call('Grep', { pattern: 'x', glob: `--pre=${pre}` }); call('Glob', { pattern: `--pre=${pre}` });
      const all = call('Grep', { pattern: 'needle' }); const listed = call('ListDir', { path: 'src' }); const found = call('Glob', { pattern: '**/*.ts' });
      return { ok: refused.every(r => r === null) && !existsSync(marker) && all === 'src/a.ts:1:uncommitted needle-99'
        && listed === 'a.ts\nlink' && found === 'src/a.ts', refused, all, listed, found };
    }
    const driver: FleetDriver = unbound
      ? createSubagentCapsuleFleetDriver(new AgentRegistry(), () => ({ definition: { name: 'unbound', tools: [], systemPrompt: '' }, tools: [] }))
      : await liveSubagentCapsuleFleetDriver();
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'snapshot-tools', repo }),
      universe: 'sim', stateRoot: state, configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({ goals: ['one', 'two'].map(id => ({ id, goal: 'Verify the marker in this repository and review which export is affected.', ...(verify ? { verb: 'verify' } : { isolationTags: ['verb:verify'] }) })),
      kind: 'subagent', params: { repo, workdir }, owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }),
      ...(ordinaryVerify ? { bodyKinds: await loadBatchBodyKinds() } : {}),
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) });
    const states = result.envelopes.map(e => e.state); const rows = capsuleWorkspaceRows(state);
    const requests = existsSync(capture) ? readFileSync(capture, 'utf8') : '';
    if (name === 'no-lockfile') return { ok: states.every(s => s !== 'done') && rows.length === 0 && requests === '', states, rows: rows.length };
    if (verify) {
      const bodies = join(state, 'elans', 'runs', 'snapshot-tools', 'bodies');
      const receipts = existsSync(bodies) ? readdirSync(bodies).flatMap(id => {
        const file = join(bodies, id, 'artifacts', 'review.receipt.json');
        return existsSync(file) ? [JSON.parse(readFileSync(file, 'utf8'))] : [];
      }) : [];
      const events = existsSync(bodies) ? readdirSync(bodies).flatMap(id => {
        const file = join(bodies, id, 'artifacts', 'review.events.jsonl');
        return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
      }) : [];
      return { ok: states.join() === 'done,done', states, receipts, events, requests, concurrent: result.maxConcurrent, summaries: result.envelopes.map(e => e.summary) };
    }
    const trees = [...new Set(rows.map(r => r.path))];
    const sealed = trees.length === 1 && (statSync(join(trees[0]!, 'src', 'a.ts')).mode & 0o222) === 0;
    return { ok: states.join() === 'done,done' && rows.length === 2 && rows.every(r => r.state === 'released' && r.level === 'L1' && r.tag === 'verb:verify') && sealed
      && requests.includes('src/a.ts:1:export const a = \\"needle-42\\";') && !requests.includes('needle-99')
      && !existsSync(join(repo, '.worktrees')), states,
      summaries: result.envelopes.map(e => e.summary), concurrent: result.maxConcurrent, rows: rows.map(r => r.state), trees: trees.length, sealed,
      left: existsSync(join(repo, '.worktrees')) ? readdirSync(join(repo, '.worktrees')) : [] };
  } finally {
    store.close(); setTestStateRoot(previous ?? null);
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}
export const simWorldScenarios: readonly SimWorldScenario[] = snapshotCases.map(name => ({
  id: name === 'live' ? 'GOAL-SUBAGENT-CAPSULE-SNAPSHOT-TOOLS-PROOF' : `SUBAGENT-CAPSULE-SNAPSHOT-${name.toUpperCase()}`,
  title: `Subagent capsule snapshot: ${name}`,
  async run(ctx) {
    const r = await snapshotToolsScene(join(ctx.universeRoot, name), name); ctx.recorder.event('snapshot-tools', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'snapshot tools mismatch', diff: JSON.stringify(r) };
  },
}));
