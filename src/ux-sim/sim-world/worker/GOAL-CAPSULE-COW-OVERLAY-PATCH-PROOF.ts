import { openWorkspaceStore, workspaceSalvageId } from '../../../worker/capsule-workspace-store.js';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { CapsuleView, materializeWorkspace, type WorkspaceAdapter } from '../../../worker/capsule-workspace-view.js';
import { buildCliAgentTools } from '../../../cli/agent-cli.js';
import { shipLocal } from '../../../worker/capsule-ship-to-hq.js';
import type { SimWorldScenario } from '../types.js';
const check = (v: unknown, reason: string) => { if (!v) throw Error(reason); };
const git = (repo: string, args: readonly string[]) => execFileSync('git', ['-C', repo, ...args], { env: process.env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
/** This repository's own committed links and the dependency link every pooled snapshot carries. */
async function repositoryScene() {
  const root = mkdtempSync(join(tmpdir(), 'overlay-repository-')), lower = join(root, 'snapshot'); mkdirSync(lower);
  const source = join(import.meta.dir, '../../../..'); const base = git(source, ['rev-parse', 'HEAD']);
  try {
    const links = git(source, ['ls-files', '-s']).split('\n').filter(l => l.startsWith('120000')).map(l => l.split('\t')[1]!);
    const dirs = [...new Set([...links.map(l => l.split('/')[0]!), 'graphs', 'src'])];
    execFileSync('sh', ['-c', 'git -C "$1" archive "$2" -- $4 | tar -x -C "$3"', 'sh', source, base, lower, dirs.join(' ')]);
    mkdirSync(join(root, 'deps', 'node_modules', 'pkg'), { recursive: true }); writeFileSync(join(root, 'deps', 'node_modules', 'pkg', 'index.js'), 'dependency needle');
    symlinkSync('../deps/node_modules', join(lower, 'node_modules')); check(links.length > 0, 'repository has no committed links');
    const view = new CapsuleView(lower, join(root, 'body', 'upper'));
    const adapter: WorkspaceAdapter = { materialize: (v, target, mount) => materializeWorkspace(v, target, mount, process.platform === 'darwin' ? ['clonefile'] : ['copy']) };
    const tools = buildCliAgentTools(undefined, undefined, lower, undefined, { view, adapter });
    const call = async (name: string, args: Record<string, unknown>) => {
      const value = await tools.dispatch(name, args); check(!JSON.stringify(value).includes('workspace-refused'), JSON.stringify(value)); return value; };
    for (const link of links) check(view.read(link).equals(readFileSync(join(source, link))), `link unreadable: ${link}`);
    check(String(await call('ListDir', { path: 'src/worker' })).includes('fleet.ts'), 'listing missing');
    check(String(await call('Grep', { pattern: 'export function pickBody', path: 'src' })).includes('src/worker/body-picker.ts:'), 'search missing');
    await call('Write', { file_path: 'src/worker/fleet.ts', content: 'overlay needle' });
    check(await call('Grep', { pattern: 'overlay needle', path: 'src/worker/fleet.ts' }) === 'src/worker/fleet.ts:1:overlay needle', 'search ignored the edit');
    const quiet = new CapsuleView(lower, join(root, 'quiet', 'upper')); quiet.write('src/new.ts', 'new'); quiet.delete('src/worker/fleet.ts');
    const linked = await tools.dispatch('Write', { file_path: links[0], content: 'x' }); check(JSON.stringify(linked).includes('workspace-refused'), 'write replaced a link');
    await call('Bash', { command: 'cat node_modules/pkg/index.js > shell.txt && mkdir -p src/new && echo made > src/new/file.txt' });
    const bare = join(root, 'repo'); git(root, ['init', '-q', '--bare', bare]);
    writeFileSync(join(bare, 'objects', 'info', 'alternates'), `${resolve(source, git(source, ['rev-parse', '--git-common-dir']), 'objects')}\n`);
    const paths = (commit: string) => git(bare, ['ls-tree', '-r', '--name-only', commit]).split('\n');
    // Only part of the repository was extracted, so compare inside the extracted folders.
    const changed = git(bare, ['diff-tree', '-r', '--name-status', base, view.commit(bare, base, 'repository')]).split('\n')
      .filter(l => dirs.includes(l.split('\t')[1]!.split('/')[0]!) || /shell\.txt$|node_modules/.test(l));
    check(changed.join() === ['A\tshell.txt', 'A\tsrc/new/file.txt', 'M\tsrc/worker/fleet.ts'].join(), `unexpected change: ${changed.slice(0, 5).join(' ')}`);
    check(paths(base).length > 1000, 'base tree missing');
    const light = git(bare, ['diff-tree', '-r', '--name-status', base, quiet.commit(bare, base, 'no shell')]);
    check(light === 'A\tsrc/new.ts\nD\tsrc/worker/fleet.ts', `unexpected light change: ${light.slice(0, 200)}`);
    symlinkSync(join(root, 'deps'), join(lower, 'src', 'outside'));
    const outside = await buildCliAgentTools(undefined, undefined, lower, undefined, { view: new CapsuleView(lower, join(root, 'other', 'upper')), adapter })
      .dispatch('Read', { file_path: 'src/outside/node_modules/pkg/index.js' });
    check(JSON.stringify(outside).includes('workspace-refused'), 'outside link accepted');
  } finally { rmSync(root, { recursive: true, force: true }); }
}
export async function scene(kind: string, mutate = false) {
  if (kind === 'repository') return repositoryScene();
  const root = mkdtempSync(join(tmpdir(), 'overlay-scene-')), lower = join(root, 'snapshot'), repo = join(root, 'repo');
  try {
    mkdirSync(lower); mkdirSync(repo); git(repo, ['init', '-q']);
    git(repo, ['config', 'user.name', 'fixture']); git(repo, ['config', 'user.email', 'fixture@example.invalid']);
    for (const dir of [lower, repo]) { writeFileSync(join(dir, 'same.txt'), 'base'); writeFileSync(join(dir, 'delete.txt'), 'delete'); }
    git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']); const base = git(repo, ['rev-parse', 'HEAD']);
    git(repo, ['update-ref', 'refs/remotes/origin/main', base]);
    const a = new CapsuleView(lower, join(root, 'a', 'upper')), b = new CapsuleView(lower, join(root, 'b', 'upper'));
    check(!existsSync(a.upper) && !existsSync(b.upper), 'creation copied tree files');
    let promotions = 0;
    // Missing pool/platform capability seam: a real isolated tree, never a fabricated tool result.
    const adapter: WorkspaceAdapter = { materialize(view, target) { promotions++; cpSync(view.lower, target, { recursive: true }); } };
    const tools = buildCliAgentTools(undefined, undefined, lower, undefined, { view: a, adapter });
    const call = async (name: string, args: Record<string, unknown>) => {
      if (mutate && name === 'Write') writeFileSync(join(lower, String(args.file_path)), String(args.content));
      const value = await tools.dispatch(name, args); check(!(value && typeof value === 'object' && 'error' in value), JSON.stringify(value)); return value;
    };
    await call('Write', { file_path: 'same.txt', content: 'a' });
    check(b.read('same.txt').toString() === 'base', 'write-through contaminated second capsule');
    if (kind === 'concurrent') {
      const other = buildCliAgentTools(undefined, undefined, lower, undefined, { view: b, adapter });
      await other.dispatch('Edit', { file_path: 'same.txt', old_string: 'base', new_string: 'b' });
      const ca = a.commit(repo, base, 'a'), cb = b.commit(repo, base, 'b');
      check(git(repo, ['show', `${ca}:same.txt`]) === 'a' && git(repo, ['show', `${cb}:same.txt`]) === 'b', 'commits mixed');
      check(git(repo, ['rev-parse', 'HEAD']) === base, 'commit moved ref before handoff');
      const result = shipLocal({ id: 'fixture', goalId: 'fixture', goal: 'overlay', baseSha: base, commit: ca,
        policy: { branchPrefix: 'capsule/', env: '', value: '', from: '', runtime: '' },
        end: { state: 'done', turns: 1, sessionId: null, reply: '', reason: '' }, git: args => git(repo, args) });
      check(result.head === ca && git(repo, ['rev-parse', 'capsule/fixture']) === ca, 'shipping lost commit');
    } else if (kind === 'preempt') {
      await call('Bash', { command: 'printf shell > shell.txt' });
      await call('Bash', { command: 'printf changed > same.txt' });
      check(promotions === 1, 'promoted more than once');
      // Discard the live instance: restart/salvage reads only durable state after synthetic owner loss.
      const reopened = new CapsuleView(lower, a.upper), head = reopened.commit(repo, base, 'salvage');
      check(git(repo, ['show', `${head}:shell.txt`]) === 'shell' && git(repo, ['show', `${head}:same.txt`]) === 'changed', 'salvage lost shell output');
      const store = openWorkspaceStore(join(root, 'state'));
      try {
        store.register(a.root, repo, 'capsule-ws', base);
        const row = { ...store.port.rows()[0]!, lower, upper: a.upper };
        store.port.salvage(row);
        rmSync(a.promoted!, { recursive: true }); mkdirSync(a.promoted!); // Synthetic unmount followed by remove failure.
        store.port.salvage(store.port.rows()[0]!);
        check(git(repo, ['show', `refs/heads/capsule-salvage/${workspaceSalvageId(a.root)}:shell.txt`]) === 'shell', 'GC retry erased harvested work');
      } finally { store.close(); }
    } else {
      await call('Delete', { file_path: 'delete.txt' }); a.write('binary', new Uint8Array([0, 255, 10]), 0o755);
      const head = a.commit(repo, base, 'binary');
      check(git(repo, ['ls-tree', head, 'delete.txt']) === '', 'whiteout ignored');
      check(git(repo, ['ls-tree', head, 'binary']).startsWith('100755'), 'mode lost');
      check(execFileSync('git', ['-C', repo, 'show', `${head}:binary`]).equals(Buffer.from([0, 255, 10])), 'binary changed');
      symlinkSync(root, join(a.upper, 'outside'));
      for (const file_path of ['../escape', 'outside/escape']) {
        const result = await tools.dispatch('Write', { file_path, content: 'bad' });
        check(JSON.stringify(result).includes('workspace-refused'), 'escape accepted');
      }
    }
    check(readFileSync(join(lower, 'same.txt'), 'utf8') === 'base', 'snapshot changed');
  } finally { rmSync(root, { recursive: true, force: true }); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = ['concurrent', 'preempt', 'binary-escape', 'repository'].map(kind => ({
  id: kind === 'concurrent' ? 'GOAL-CAPSULE-COW-OVERLAY-PATCH-PROOF' : `CAPSULE-COW-${kind.toUpperCase()}`,
  title: `Overlay ${kind}`, async run() { try { await scene(kind); return { ok: true }; } catch (e) { return { ok: false, diff: String(e), reason: String(e) }; } },
}));
