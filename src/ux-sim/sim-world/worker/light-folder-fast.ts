// LIGHT-FOLDER-FAST: 12-23, a subagent waited 11 s (7 to 19) for its light folder. Mounting took 5 ms and opening it 104 ms; the rest was the size of
// every folder on the server (54 to 75 of them, `du` over 47,000 files each), measured under the pool lock each time one row was changed.
// Real: the subagent driver, the snapshot pool, the folder ledger, the view. Given: a repository, three other bodies' folders, a `du` that keeps its questions.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { acquireLiveSnapshot } from '../../../worker/capsule-snapshot-live.js';
import { capsuleWorkspaceRows } from '../../../worker/capsule-snapshot-pool.js';
import { finishWorkspace, openWorkspaceStore } from '../../../worker/capsule-workspace-store.js';
import { CapsuleView, materializeWorkspace } from '../../../worker/capsule-workspace-view.js';
import { loadBatchBodyKinds, loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import type { ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createSubagentCapsuleFleetDriver, liveCapsuleAgentOptions } from '../../../worker/fleet-subagent-capsule.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FAKE = 'ELANOUS_TEST_FAKE_LLM';
const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

async function twoBodies(root: string) {
  const state = join(root, 'state'), repo = join(root, 'repo'), bin = join(root, 'bin'), asked = join(root, 'du.txt');
  for (const d of [join(repo, 'docs'), join(repo, 'dep'), bin, state]) mkdirSync(d, { recursive: true });
  writeFileSync(join(repo, 'dep', 'package.json'), '{"name":"dep","version":"1.0.0"}');
  writeFileSync(join(repo, 'package.json'), '{"name":"scene","dependencies":{"dep":"file:./dep"}}');
  writeFileSync(join(repo, '.gitignore'), 'node_modules\n'); writeFileSync(join(repo, 'docs', 'guide.md'), 'first\n');
  execFileSync('bun', ['install'], { cwd: repo, stdio: 'pipe' });
  git(repo, ['init', '-q', '-b', 'main']); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
  const remote = join(root, 'remote.git'); git(repo, ['init', '-q', '--bare', remote]); git(repo, ['remote', 'add', 'origin', remote]); git(repo, ['push', '-qu', 'origin', 'main']);
  writeFileSync(asked, ''); writeFileSync(join(bin, 'du'), `#!/bin/sh\nfor p; do :; done\necho "$p" >> '${asked}'\necho "4 $p"\n`); chmodSync(join(bin, 'du'), 0o755);
  // Three other bodies already have a folder on this server.
  const others = ['one', 'two', 'three'].map(n => join(root, 'others', n)), folders = openWorkspaceStore(state);
  for (const path of others) { mkdirSync(path, { recursive: true }); folders.register(path, repo, 'capsule-ws'); }
  folders.close();
  const keys = ['ELANOUS_LLM_MODE', `${FAKE}_RESPONSE`, `${FAKE}_TOOL_CALL`, 'PATH'], saved = keys.map(k => [k, process.env[k]] as const), previous = getTestStateRoot();
  const store = new WorkerRegistryStore(':memory:');
  setTestStateRoot(state);
  try {
    process.env.PATH = `${bin}${delimiter}${process.env.PATH}`; process.env.ELANOUS_LLM_MODE = 'fake'; process.env[`${FAKE}_RESPONSE`] = 'Done.';
    const host: ChildHarnessHost = { git, start() { throw new Error('no child harness here'); }, rssBytes: () => null, openDraftPr: () => 'https://example.invalid/repo/pull/1', prExists: () => true };
    const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), await liveCapsuleAgentOptions(), host, { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null },
      { acquireSnapshot: (r, base, s) => acquireLiveSnapshot(r, base, 'fleet-subagent', s, (c, a) => git(c, a)) });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'light-folder-fast', repo }), universe: 'sim', stateRoot: state, configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const bodyKinds = await loadBatchBodyKinds(), checked: number[] = [], ended: (string | undefined)[] = [];
    for (const n of [1, 2]) {
      process.env[`${FAKE}_TOOL_CALL`] = JSON.stringify({ when: `Update docs/guide.md ${n}`, name: 'Bash', args: { command: `echo body-${n} > docs/guide.md` } });
      const run = await runFleetBatch({ goals: [{ id: `light-${n}`, goal: `Update docs/guide.md ${n}`, verb: 'make', files: ['docs/guide.md'] }], bodyKinds, kind: 'subagent', params: { repo, workdir, allowedPaths: ['docs/**'] },
        owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }), host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 }, policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) });
      ended.push(run.envelopes[0]?.state);
      checked.push(statSync(join(dirname(capsuleWorkspaceRows(state)[0]!.path), 'LINKS-CHECKED'), { throwIfNoEntry: false })?.mtimeMs ?? 0);
    }
    const outcomes = readFileSync(join(state, 'capsule-workspace-outcomes.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { commit: string | null; madeMs?: Record<string, number> });
    // The end of a mission writes one row as well.
    finishWorkspace(others[0]!, false, 60_000, state, Date.now(), join(root, 'marker'));
    const measured = readFileSync(asked, 'utf8').split('\n').filter(p => others.some(o => p.endsWith(o))).length;
    const after = openWorkspaceStore(state); let kept: string[]; try { kept = others.map(o => after.port.row!(o) ?? after.port.rows().find(r => r.path.endsWith(o))!).map(r => r.state); } finally { after.close(); }
    return { ended, measured, once: checked[0]! > 0 && checked[0] === checked[1], texts: outcomes.map(o => o.commit && git(repo, ['show', `${o.commit}:docs/guide.md`])),
      steps: outcomes.map(o => Object.keys(o.madeMs ?? {}).join()), kept };
  } finally { store.close(); setTestStateRoot(previous ?? null); for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
}
/** A link that leaves the tree is refused before the first body, and the tree is not marked as looked at; a tree outside the pool is looked at every time. */
function links(root: string) {
  const make = (name: string, pooled: boolean) => { const dir = join(root, name), tree = join(dir, 'tree'); mkdirSync(join(tree, 'src'), { recursive: true }); writeFileSync(join(tree, 'src', 'a.ts'), 'a'); if (pooled) writeFileSync(join(dir, 'READY'), '{}'); return tree; };
  const open = (tree: string, body: string) => { try { const view = new CapsuleView(tree, join(root, body, 'upper')); materializeWorkspace(view, join(root, body, 'tree'), () => {}, ['copy']); return view.madeMs ? 'made' : 'not measured'; } catch (e) { return String(e).includes('workspace-refused') ? 'refused' : String(e); } };
  const bad = make('bad', true), own = make('own', false); symlinkSync(root, join(bad, 'src', 'outside'));
  const got = { bad: open(bad, 'b1'), badAgain: open(bad, 'b2'), marked: existsSync(join(dirname(bad), 'LINKS-CHECKED')), own: open(own, 'o1'), ownMarked: existsSync(join(dirname(own), 'LINKS-CHECKED')) };
  symlinkSync(root, join(own, 'src', 'outside'));
  return { ...got, ownLater: open(own, 'o2') };
}
const CASES: Record<string, { title: string; run(root: string): unknown; want: unknown }> = {
  'ONE-ROW': { title: 'Two bodies get their light folders on a server that has others: nobody else\'s folder is measured, the tree is looked at once, and each step\'s time is kept', run: twoBodies,
    want: { ended: ['done', 'done'], measured: 0, once: true, texts: ['body-1', 'body-2'], steps: ['snapshot,scan,record,mount,open', 'snapshot,scan,record,mount,open'], kept: ['harvested', 'live', 'live'] } },
  'LINK-LEAVES': { title: 'A pooled tree with a link that leaves it is refused every time and never marked; a tree outside the pool is looked at for each body', run: links,
    want: { bad: 'refused', badAgain: 'refused', marked: false, own: 'made', ownMarked: false, ownLater: 'refused' } },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([name, c]) => ({ id: `LIGHT-FOLDER-${name}`, title: c.title, async run(ctx) {
  const root = join(ctx.universeRoot, name); mkdirSync(root, { recursive: true });
  const got = await c.run(root), ok = JSON.stringify(got) === JSON.stringify(c.want); ctx.recorder.event('light-folder', { ok, got });
  return ok ? { ok: true } : simWorldFailure('a light folder waited for work that is not its own', JSON.stringify({ want: c.want, got }));
} }));
