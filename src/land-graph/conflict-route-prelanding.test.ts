import { spawnSync } from 'node:child_process';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { listChecklist } from '../release-loop/checklist.js';
import { repairCellDeps } from '../cli/land-graph-cli.js';
import { repairCellPass } from './repair-cell.js';
import { openMsgStore } from '../msg/msg-store.js';
import { runFlowNode } from '../kit/flow-council/node.js';
import { GitWorld } from '../kit/smart-merge/fixture.js';
import { readConflictScanSummary, scanConflictedPrs, type ConflictScanIo } from './conflict-route.js';
import type { PrInfo } from './land-graph.js';
const dirs: string[] = [];
const previous = getElanousConfigDirOverride();
afterEach(() => { if (previous) setElanousConfigDir(previous); else resetElanousConfigDir(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const sha = (n: number) => n.toString(16).padStart(40, '0');
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'conflict-prescan-')); dirs.push(root);
  writeFileSync(join(root, 'config.json'), JSON.stringify({ release: { graph: { version: '9.9.9' } } }));
  setElanousConfigDir(root); return root;
}
const pr: PrInfo = { number: 210, head: sha(210), base: 'main', draft: false, state: 'OPEN', title: 'fixture', author: 'OP', headRef: 'fleet/test', files: ['src/example.ts'], headMove: 'CONFLICTING' };
function ports(change: Partial<ConflictScanIo> = {}): ConflictScanIo {
  return { listPrs: async () => [pr], prNow: async () => pr, post: () => {},
    git: args => {
      const result = (status: number | null, stdout = '', stderr = '') => ({ status, stdout, stderr });
      if (args[0] === 'ls-remote') return result(0, `${sha(900)}\trefs/heads/main\n`);
      if (args[0] === 'fetch' || args[0] === 'cat-file') return result(0);
      if (args[0] === 'rev-parse') return result(0, sha(900));
      if (args[0] === 'merge-base') return args[1] === '--is-ancestor' ? result(1) : result(0, sha(899)); if (args[0] === 'diff') return result(0, 'patch'); if (args[0] === 'read-tree') return result(0); if (args[0] === 'apply') return result(1, '', 'patch does not apply');
      if (args[0] === 'merge-tree') return result(1, `${sha(901)}\nsrc/example.ts\n`);
      if (args[0] === 'cherry') return result(0, `+ ${pr.head}\n`);
      return result(128);
    }, ...change };
}
const invoke = (root: string, io: ConflictScanIo) => runFlowNode({ nodeInput: { operation: 'conflicts' }, input: { vars: { stateRoot: root } }, outputs: {} }, Date.parse('2026-12-23T00:00:00Z'), undefined, undefined, undefined, undefined, io);
test('conflict scan fails closed when the installed runtime policy is missing', async () => {
  const root = setup(), previousRuntime = process.env.ELANOUS_RUNTIME_ROOT;
  process.env.ELANOUS_RUNTIME_ROOT = root;
  let listed = false;
  try {
    const result = await scanConflictedPrs(root, Date.parse('2026-12-23T00:00:00Z'), ports({ listPrs: async () => { listed = true; return [pr]; } }));
    expect(result.outcome).toBe('fail');
    expect(result.error).toContain(join(root, 'graphs', 'policies', 'fleet-conductor.yaml'));
    expect(listed).toBe(false);
    expect(readConflictScanSummary(root)).toBeNull();
  } finally {
    if (previousRuntime === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
    else process.env.ELANOUS_RUNTIME_ROOT = previousRuntime;
  }
});
test('unreadable main, broken Git output and unknown merge state never create a goal or a close candidate', async () => {
  const root = setup();
  const p = ports();
  const failFetch = ports({ git: args => args[0] === 'fetch' ? { status: null, stdout: '', stderr: 'timeout' } : p.git(args) });
  expect(await invoke(root, failFetch)).toMatchObject({ outcome: 'fail' });
  const broken = ports({ git: args => args[0] === 'merge-tree' ? { status: 1, stdout: 'broken', stderr: '' } : p.git(args) });
  expect(await invoke(root, broken)).toMatchObject({ outcome: 'partial' });
  const unknown = { ...pr, headMove: undefined };
  expect(await invoke(root, ports({ listPrs: async () => [unknown], prNow: async () => unknown, git: args => args[0] === 'merge-tree' ? { status: null, stdout: '', stderr: 'unknown' } : p.git(args) }))).toMatchObject({ outcome: 'partial' });
  const empty = ports({ git: args => args[0] === 'cherry' ? { status: 0, stdout: '', stderr: '' } : p.git(args) });
  expect(await invoke(root, empty)).toMatchObject({ outcome: 'partial' }); expect(await invoke(root, ports({ prNow: async () => ({ ...pr, headRef: 'hand/moved' }) }))).toMatchObject({ outcome: 'partial' });
  let mainReads = 0; expect(await invoke(root, ports({ git: args => args[0] === 'ls-remote' && ++mainReads > 1 ? { status: 0, stdout: `${sha(901)}\trefs/heads/main\n`, stderr: '' } : p.git(args) }))).toMatchObject({ outcome: 'partial' });
  expect(readConflictScanSummary(root)).not.toBeNull(); expect(await invoke(root, failFetch)).toMatchObject({ outcome: 'fail' }); expect(readConflictScanSummary(root)).toBeNull();
  const noOwner = { ...pr, headRef: 'hand/work', author: 'unknown' }; expect(await invoke(root, ports({ listPrs: async () => [noOwner], prNow: async () => noOwner }))).toMatchObject({ outcome: 'partial' });
  const zero = { ...pr, number: 0 };
  expect(await invoke(root, ports({ listPrs: async () => [zero], prNow: async () => zero }))).toMatchObject({ outcome: 'fail' }); expect(listChecklist('9.9.9').items).toHaveLength(0);
  const ledger = join(root, 'flow-council', 'conflicts.jsonl');
  expect(readFileSync(ledger, 'utf8')).not.toContain('close-candidate');
  writeFileSync(ledger, JSON.stringify({ kind: 'owner-notified', pr: pr.number, head: pr.head }) + '\n');
  expect(await invoke(root, ports())).toMatchObject({ outcome: 'fail' }); expect(readConflictScanSummary(root)).toBeNull();
});
test('an existing goal on an older board receives the reason without another copy', async () => {
  const root = setup();
  writeFileSync(join(root, 'config.json'), JSON.stringify({ release: { graph: { version: '9.9.8' } } }));
  const rc = repairCellDeps().repairCell!, policy = rc.policy();
  const result = repairCellPass({ ...rc, policy: () => ({ ...policy, cell: { ...policy.cell, idPrefix: 'EARLIER-REPAIR-' } }) }, [{ pr: pr.number, head: pr.head, action: 'refuse', cls: 'pregate-red', why: 'earlier reason', next: { owner: 'author', action: 'fix' } }], new Map([[pr.number, pr]]), [], true);
  expect(result.outcomes[0]?.action).toBe('added');
  writeFileSync(join(root, 'config.json'), JSON.stringify({ release: { graph: { version: '9.9.9' } } }));
  expect(await invoke(root, ports())).toMatchObject({ outcome: 'ok' });
  expect(readConflictScanSummary(root)?.conflicts).toEqual([{ pr: pr.number, head: pr.head, main: sha(900), evidence: `main ${sha(900)} conflicts with head ${pr.head}: src/example.ts` }]);
  const older = listChecklist('9.9.8').items.filter(i => i.source === `PR #${pr.number}`);
  expect(older).toHaveLength(1); expect(older[0]?.body).toContain('earlier reason'); expect(older[0]?.body).toContain('merge-conflict'); expect(listChecklist('9.9.9').items).toHaveLength(0);
});
test('capacity overflow rings a retry and the next pass finishes the backlog', async () => {
  const root = setup(), cap = repairCellDeps().repairCell!.policy().perTickMax;
  const batch = Array.from({ length: cap + 1 }, (_, i) => ({ ...pr, number: 300 + i, head: sha(300 + i) }));
  const io = ports({ listPrs: async () => batch, prNow: async n => batch.find(p => p.number === n) ?? null });
  expect(await invoke(root, io)).toMatchObject({ outcome: 'partial' }); expect(listChecklist('9.9.9').items).toHaveLength(cap); expect(readFileSync(join(root, 'flow-council', 'conflict-retry.bell'), 'utf8')).not.toBeEmpty(); expect(await invoke(root, io)).toMatchObject({ outcome: 'ok' }); expect(listChecklist('9.9.9').items).toHaveLength(cap + 1);
}, 60_000);
test('a changed human owner is notified once without opening a goal', async () => {
  const root = setup(), human = { ...pr, headRef: 'hand/work' }, sent: string[] = [];
  const io = ports({ listPrs: async () => [human], prNow: async () => human, post: to => { sent.push(to); } });
  await invoke(root, io); await invoke(root, io); human.author = 'TC'; await invoke(root, io); await invoke(root, io);
  expect(sent).toEqual(['OP', 'TC']); expect(listChecklist('9.9.9').items).toHaveLength(0);
});
test('a goal update that fails keeps the pass partial with its reason until the retry lands it', async () => {
  const root = setup();
  writeFileSync(join(root, 'config.json'), JSON.stringify({ release: { graph: { version: '9.9.8' } } }));
  const rc = repairCellDeps().repairCell!, policy = rc.policy();
  const result = repairCellPass({ ...rc, policy: () => ({ ...policy, cell: { ...policy.cell, idPrefix: 'EARLIER-REPAIR-' } }) }, [{ pr: pr.number, head: pr.head, action: 'refuse', cls: 'pregate-red', why: 'earlier reason', next: { owner: 'author', action: 'fix' } }], new Map([[pr.number, pr]]), [], true);
  expect(result.outcomes[0]?.action).toBe('added');
  writeFileSync(join(root, 'config.json'), JSON.stringify({ release: { graph: { version: '9.9.9' } } }));
  const earlier = listChecklist('9.9.8').items.find(i => i.source === `PR #${pr.number}`)!;
  const board = join(root, 'release', 'features.sqlite');
  const db = new Database(board);
  db.exec(`CREATE TRIGGER probe_goal_locked BEFORE INSERT ON assignments WHEN NEW.feature_id = '${earlier.id}' AND NEW.version = '9.9.8' AND EXISTS (SELECT 1 FROM assignments WHERE feature_id = NEW.feature_id AND version = NEW.version) BEGIN SELECT RAISE(ABORT, 'goal update failed'); END`); // the goal's board refuses this one update, like a board that cannot take it
  const failed = await invoke(root, ports());
  db.exec('DROP TRIGGER probe_goal_locked'); db.close();
  expect(failed).toMatchObject({ outcome: 'partial' });       // a reason that never landed is not a finished pass
  const carried = readConflictScanSummary(root)?.unmeasured.find(row => row.pr === pr.number && row.head === pr.head);
  expect(carried?.why).toBe('repair goal update failed');
  expect(await invoke(root, ports())).toMatchObject({ outcome: 'ok' });   // the retry lands the reason on the goal
  const older = listChecklist('9.9.8').items.filter(i => i.source === `PR #${pr.number}`);
  expect(older).toHaveLength(1);
  expect(older[0]?.body).toContain(`merge-conflict for head ${pr.head}`);
  expect(readConflictScanSummary(root)?.unmeasured).toHaveLength(0);
  expect(listChecklist('9.9.9').items).toHaveLength(0);        // one goal, still no second copy
});
test('a failed owner notification stays unmeasured with its reason until the retry sends it once', async () => {
  const root = setup();
  const human = { ...pr, headRef: 'hand/work' };
  const sent: string[] = [];
  let down = true;
  const io = ports({ listPrs: async () => [human], prNow: async () => human, post: to => { if (down) throw Error('mail store down'); sent.push(to); } });
  expect(await invoke(root, io)).toMatchObject({ outcome: 'partial' });
  expect(readConflictScanSummary(root)?.unmeasured.find(row => row.pr === human.number)?.why).toBe('owner notification failed');
  down = false;
  expect(await invoke(root, io)).toMatchObject({ outcome: 'ok' });
  expect(sent).toEqual(['OP']);                               // exactly one mail once the store recovers
  expect(readConflictScanSummary(root)?.unmeasured).toHaveLength(0);
  const rows = readFileSync(join(root, 'flow-council', 'conflicts.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as { kind: string });
  expect(rows.filter(r => r.kind === 'owner-notified')).toHaveLength(1);
  expect(listChecklist('9.9.9').items).toHaveLength(0);
});
test('a missing or broken scan summary is unmeasured', () => {
  const root = setup();
  expect(readConflictScanSummary(root)).toBeNull();
  mkdirSync(join(root, 'flow-council'), { recursive: true });
  writeFileSync(join(root, 'flow-council', 'conflicts.json'), '{broken');
  expect(readConflictScanSummary(root)).toBeNull();
});
test('real Git distinguishes a conflict from a patch already present on main', async () => {
  const root = setup();
  const world = new GitWorld({ 'src/a.ts': 'base\n' });
  try {
    const head = world.onBranch('fleet/real-git', { 'src/a.ts': 'feature\n' }, 'feature', 'main');
    world.onMain({ 'src/a.ts': 'main\n' });
    world.l(['fetch', '-q', 'origin', 'fleet/real-git']);
    const realPr: PrInfo = { ...pr, number: 220, head, headRef: 'fleet/real-git', files: ['src/a.ts'], headMove: undefined };
    const real = ports({ listPrs: async () => [realPr], prNow: async () => realPr, git: (args, options) => { const r = spawnSync('git', ['-C', world.land, ...args], { encoding: 'utf8', ...options }); return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') }; } });
    expect(await invoke(root, real)).toMatchObject({ outcome: 'ok' }); expect(listChecklist('9.9.9').items.filter(i => i.source === 'PR #220')).toHaveLength(1);
  } finally { world.dispose(); }
  const contained = new GitWorld({ 'src/a.ts': 'base\n' });
  try {
    const head = contained.onBranch('fleet/contained', { 'src/a.ts': 'feature\n' }, 'feature', 'main');
    contained.checkout('main'); contained.a(['merge', '--squash', head]); contained.commit('independent squash'); contained.a(['push', '-q', 'origin', 'main']);
    contained.onMain({ 'src/a.ts': 'feature\nmain changed later\n' });
    contained.l(['fetch', '-q', 'origin', 'fleet/contained']);
    const realPr: PrInfo = { ...pr, number: 221, head, headRef: 'fleet/contained', files: ['src/a.ts'] };
    const real = ports({ listPrs: async () => [realPr], prNow: async () => realPr, git: (args, options) => { const r = spawnSync('git', ['-C', contained.land, ...args], { encoding: 'utf8', ...options }); return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') }; } });
    expect(await invoke(root, real)).toMatchObject({ outcome: 'ok' }); expect(listChecklist('9.9.9').items.filter(i => i.source === 'PR #221')).toHaveLength(0); expect(readConflictScanSummary(root)?.closeCandidates.find(row => row.pr === 221)?.evidence).toBeTruthy();
    contained.onMain({ 'src/a.ts': 'feature was removed\n' });
    expect(await invoke(root, real)).toMatchObject({ outcome: 'partial' }); expect(readConflictScanSummary(root)?.closeCandidates.find(row => row.pr === 221)).toBeUndefined();
  } finally { contained.dispose(); }
}, 60_000);
/** Run the real flow node in separate processes against one board and mail database. */
function childScript(root: string) {
  const file = join(root, 'worker.ts');
  const config = resolve(import.meta.dir, '../elanous-config-dir.ts');
  const node = resolve(import.meta.dir, '../kit/flow-council/node.ts');
  const mail = resolve(import.meta.dir, '../msg/msg-store.ts');
  writeFileSync(file, `import { setElanousConfigDir } from ${JSON.stringify(config)};
import { runFlowNode } from ${JSON.stringify(node)};
import { openMsgStore } from ${JSON.stringify(mail)};
const root = process.argv[2], mode = process.argv[3];
setElanousConfigDir(root);
const head = 'd'.repeat(40), main = 'e'.repeat(40), tree = 'f'.repeat(40);
const pr = { number: 211, head, base: 'main', draft: false, state: 'OPEN', title: 'fixture', author: 'OP', headRef: mode === 'race' ? 'fleet/race' : 'hand/work', files: ['src/a.ts'], headMove: 'CONFLICTING' };
const io = { listPrs: async () => [pr], prNow: async () => pr,
  git: (a) => { const r=(status,stdout='',stderr='')=>({status,stdout,stderr}); if(a[0]==='ls-remote') return r(0,main+'\\trefs/heads/main\\n'); if(a[0]==='fetch'||a[0]==='cat-file') return r(0); if(a[0]==='rev-parse') return r(0,main); if(a[0]==='merge-base') return a[1]==='--is-ancestor'?r(1):r(0,main); if(a[0]==='diff') return r(0,'patch'); if(a[0]==='read-tree') return r(0); if(a[0]==='apply') return r(1,'','patch does not apply'); if(a[0]==='merge-tree') return r(1,tree+'\\nsrc/a.ts\\n'); if(a[0]==='cherry') return r(0,'+ '+head+'\\n'); return r(128); },
  post: (to, body, key) => { const s=openMsgStore(); try { s.postIdempotent(key,{from:'land-graph',to,kind:'info',body}); } finally { s.close(); } if(mode==='crash') process.exit(42); } };
const result = await runFlowNode({nodeInput:{operation:'conflicts'},input:{vars:{stateRoot:root}},outputs:{}}, Date.parse('2026-12-23T00:00:00Z'),undefined,undefined,undefined,undefined,io);
if (result.outcome !== 'ok') { console.error(JSON.stringify(result)); process.exit(1); }
`);
  return file;
}
async function child(file: string, root: string, mode: string) {
  const p = Bun.spawn([process.execPath, file, root, mode], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness' } });
  const [code, stderr] = await Promise.all([p.exited, new Response(p.stderr).text()]);
  return { code, stderr };
}
test('two processes produce one repair goal', async () => {
  const root = setup(), file = childScript(root);
  const result = await Promise.all([child(file, root, 'race'), child(file, root, 'race')]);
  for (const worker of result) if (worker.code !== 0) throw new Error(`conflict worker failed: ${JSON.stringify(worker)}`);
  expect(result.sort((a, b) => a.stderr.localeCompare(b.stderr))).toEqual([
    { code: 0, stderr: '' },
    { code: 0, stderr: 'LAND-REPAIR-211: no registered scene names this cell; the scene name was not changed.\n' },
  ]);
  expect(listChecklist('9.9.9').items.filter(i => i.source === 'PR #211')).toHaveLength(1);
}, 60_000);
test('a stop after a mail commit retries without posting twice', async () => {
  const root = setup(), file = childScript(root);
  const stopped = await child(file, root, 'crash');
  if (stopped.code !== 42) throw new Error(`conflict crash worker failed: ${JSON.stringify(stopped)}`);
  expect(stopped).toEqual({ code: 42, stderr: '' });
  const resumed = await child(file, root, 'resume');
  expect(resumed).toEqual({ code: 0, stderr: '' });
  const store = openMsgStore();
  try { expect(store.list('OP').filter(m => m.body.includes('PR #211'))).toHaveLength(1); }
  finally { store.close(); }
  const rows = readFileSync(join(root, 'flow-council', 'conflicts.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as { kind: string });
  expect(rows.filter(r => r.kind === 'owner-notified')).toHaveLength(1); expect(listChecklist('9.9.9').items).toHaveLength(0);
}, 60_000);

test('conflict-summary-head-change: a carried close candidate whose PR pushed a new head is dropped at once, before the rotation measures it again', async () => {
  const root = setup();
  const chunk = (parse(readFileSync(resolve(import.meta.dir, '../../graphs/policies/fleet-conductor.yaml'), 'utf8')) as { conflict_scan?: { chunk_max_prs?: number } }).conflict_scan?.chunk_max_prs;
  if (typeof chunk !== 'number' || !Number.isSafeInteger(chunk) || chunk <= 0) throw Error('conflict_scan.chunk_max_prs is missing from fleet-conductor.yaml — the cursor policy is part of this change');
  const closePr: PrInfo = { number: 50, head: sha(50), base: 'main', draft: false, state: 'OPEN', title: 'already on main', author: 'OP', headRef: 'fleet/test', files: ['src/example.ts'], headMove: 'CONFLICTING' };
  const filler = (n: number): PrInfo => ({ number: n, head: sha(n), base: 'main', draft: false, state: 'OPEN', title: `work ${n}`, author: 'OP', headRef: `fleet/clean-${n}`, files: ['src/example.ts'], headMove: 'BEHIND' });
  let inventory: PrInfo[] = [closePr, ...Array.from({ length: chunk }, (_, i) => filler(100 + i))];
  const measured = new Map<string, number>();
  const git = (args: string[]): { status: number | null; stdout: string; stderr: string } => {
    const result = (status: number | null, stdout = '', stderr = '') => ({ status, stdout, stderr });
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
      const head = String(args[2]); measured.set(head, (measured.get(head) ?? 0) + 1);
      return head === sha(50) || head === sha(777) ? result(0) : result(1);                // PR #50's heads are ancestors of main: contained
    }
    if (args[0] === 'merge-tree') return result(0, `${sha(898)}\n`);                        // every other head merges cleanly
    if (args[0] === 'ls-remote') return result(0, `${sha(900)}\trefs/heads/main\n`);
    if (args[0] === 'fetch' || args[0] === 'cat-file' || args[0] === 'rev-list') return result(0);
    if (args[0] === 'rev-parse') return result(0, args[1]?.includes('tree') ? sha(901) : sha(900));
    if (args[0] === 'merge-base') return result(0, sha(899));
    if (args[0] === 'diff') return result(0, 'patch');
    if (args[0] === 'read-tree') return result(0);
    if (args[0] === 'apply') return result(1, '', 'patch does not apply');
    if (args[0] === 'cherry') return result(0, `+ ${args.at(-1)}\n`);
    return result(128);
  };
  const io = ports({ listPrs: async () => inventory, prNow: async n => inventory.find(x => x.number === n) ?? null, git });
  await invoke(root, io);                                                                                       // tick 1: the chunk starts at PR #50 — a contained head, so a close candidate
  expect(readConflictScanSummary(root)?.closeCandidates.find(row => row.pr === 50)?.head).toBe(sha(50));
  inventory = [{ ...closePr, head: sha(777) }, ...Array.from({ length: chunk }, (_, i) => filler(100 + i))];   // the author pushes a new head to the same PR
  await invoke(root, io);                                                                                       // tick 2: the cursor sits past PR #50 — the rotation does not reach it
  expect(measured.get(sha(777))).toBeUndefined();                                                               // the new head was never inspected this tick
  expect(readConflictScanSummary(root)?.closeCandidates.find(row => row.pr === 50)).toBeUndefined();            // the dead head's close candidate must not survive the new summary
  await invoke(root, io);                                                                                       // tick 3: the wrapped rotation measures the new head fresh
  expect(readConflictScanSummary(root)?.closeCandidates.find(row => row.pr === 50)?.head).toBe(sha(777));      // and the scan stands behind the head that exists
}, 60_000);

test('a pass that cannot measure the whole inventory in one tick resumes from the cursor and keeps every verdict', async () => {
  const root = setup();
  const chunk = (parse(readFileSync(resolve(import.meta.dir, '../../graphs/policies/fleet-conductor.yaml'), 'utf8')) as { conflict_scan?: { chunk_max_prs?: number } }).conflict_scan?.chunk_max_prs;
  if (typeof chunk !== 'number' || !Number.isSafeInteger(chunk) || chunk <= 0) throw Error('conflict_scan.chunk_max_prs is missing from fleet-conductor.yaml — the cursor policy is part of this change');
  const ownOf = (n: number): PrInfo => ({ number: n, head: sha(n), base: 'main', draft: false, state: 'OPEN', title: `work ${n}`, author: 'OP', headRef: `fleet/clean-${n}`, files: ['src/example.ts'], headMove: 'BEHIND' });
  const extOf = (n: number): PrInfo => ({ ...ownOf(n), headRef: `hand/ext-${n}` });
  const deep: PrInfo = { number: 500, head: sha(500), base: 'main', draft: false, state: 'OPEN', title: 'deep conflict', author: 'OP', headRef: 'fleet/deep', files: ['src/example.ts'], headMove: 'CONFLICTING' };
  const inventory = [extOf(50), ...Array.from({ length: chunk }, (_, i) => ownOf(100 + i)), deep, ...Array.from({ length: 10 }, (_, i) => extOf(600 + i))];
  const mergeTrees = new Map<string, number>();
  const git = (args: string[]): { status: number | null; stdout: string; stderr: string } => {
    const result = (status: number | null, stdout = '', stderr = '') => ({ status, stdout, stderr });
    if (args[0] === 'merge-tree') {
      const head = String(args.at(-1)); mergeTrees.set(head, (mergeTrees.get(head) ?? 0) + 1);
      return head === sha(500) ? result(1, `${sha(902)}\nsrc/example.ts\n`) : result(0, `${sha(898)}\n`);
    }
    if (args[0] === 'ls-remote') return result(0, `${sha(900)}\trefs/heads/main\n`);
    if (args[0] === 'fetch' || args[0] === 'cat-file' || args[0] === 'rev-list') return result(0);
    if (args[0] === 'rev-parse') return result(0, args[1]?.includes('tree') ? sha(901) : sha(900));
    if (args[0] === 'merge-base') return args[1] === '--is-ancestor' ? result(1) : result(0, sha(899));
    if (args[0] === 'diff') return result(0, 'patch');
    if (args[0] === 'read-tree') return result(0);
    if (args[0] === 'apply') return result(1, '', 'patch does not apply');
    if (args[0] === 'cherry') return result(0, `+ ${args.at(-1)}\n`);
    return result(128);
  };
  const io = ports({ listPrs: async () => inventory, prNow: async n => inventory.find(x => x.number === n) ?? null, git });
  const dead = ports({ listPrs: async () => inventory, prNow: async n => inventory.find(x => x.number === n) ?? null, git: args => args[0] === 'fetch' ? { status: null, stdout: '', stderr: 'timeout' } : git(args) });
  await invoke(root, io);                                                                              // tick 1: the chunk budget ends mid-own
  expect(listChecklist('9.9.9').items.filter(i => i.source === 'PR #500')).toHaveLength(0);             // the deep conflict sits past the cursor
  expect(mergeTrees.get(sha(50))).toBeUndefined();                                                    // own branches first, whatever the inventory order says
  expect(readConflictScanSummary(root)?.rotation).toMatchObject({ phase: 'own', after: 100 + chunk - 1 });
  expect(readFileSync(join(root, 'flow-council', 'conflict-retry.bell'), 'utf8').length).toBeGreaterThan(0);   // an unfinished rotation rings at once
  expect(await invoke(root, dead)).toMatchObject({ outcome: 'fail' });                               // a dead tick costs the chunk, never the rotation
  expect(await invoke(root, io)).toMatchObject({ outcome: 'ok' });                                    // tick 3: resumes from the cursor and wraps
  expect(listChecklist('9.9.9').items.filter(i => i.source === 'PR #500')).toHaveLength(1);
  expect(mergeTrees.get(sha(100))).toBe(1);                                                          // nothing before the cursor is ever measured twice
  expect(mergeTrees.get(sha(50))).toBe(1);
  const summary = readConflictScanSummary(root);
  expect(summary?.rotation).toMatchObject({ phase: 'own', after: null });
  expect(summary?.rotation?.wrappedAt ?? '').not.toBe('');
}, 60_000);
