// Our operations graphs change from the old form to Weave with an install. Two packages stand beside each other as on a server: the old one has the old
// text of every trigger, the new one the text of this tree. Real processes of each package tick the same state folder; only what a command does is made up.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..'), TRIGGERS = join(REPO, 'graphs/triggers'), isWeave = (text: string): boolean => /^apiVersion:\s*elanous\.dev\/graph\/v2/mu.test(text);
/** A graph of the scene that asks a person; the shipped ones that do so change later, and this way must stand before. */
const ASKS = `graph_id: scene-asks\nversion: 1\nentry_node: look\nterminal_nodes: [done, failed]\nloop:\n  title: Asks a person\n  description: Asks before it acts\n  owner: TC\n  managed_by: trigger-registry\n  trigger: { cron: '*/5 * * * *' }\n  goal: { kind: file-mtime, path: '{stateRoot}/scene/last.json' }\n  failure: { goal_deadline_min: 15, max_attempts: 1, backoff_sec: [60] }
nodes:\n  - { node_id: look, kind: observe, recipe: 'cmd:scene-look', max_visits: 1 }\n  - { node_id: ask, kind: hitl, recipe: 'approval:scene-ask', max_visits: 1 }\n  - { node_id: act, kind: observe, recipe: 'cmd:scene-act', max_visits: 1 }\n  - { node_id: done, kind: gate, max_visits: 1 }\n  - { node_id: failed, kind: gate, max_visits: 1 }
edges:\n  - { from: look, on: outcome, map: { ok: ask, fail: failed, error: failed } }\n  - { from: ask, on: outcome, map: { approved: act, rejected: failed } }\n  - { from: act, on: outcome, map: { ok: done, fail: failed, error: failed } }\n`;
const PROGRAM = `import { graphTick } from './src/graph-runner/graph-tick.ts';
import { decideGraphApproval } from './src/graph-runner/runner.ts';
import { readTriggerDecl } from './src/loops/trigger-declaration.ts';
const [what, path, root, more] = process.argv.slice(2) as string[];
const say = (x: unknown): void => console.log('RESULT ' + JSON.stringify(x));
try {
  if (what === 'read') { const { readdirSync, readFileSync } = await import('node:fs'); say(Object.fromEntries(readdirSync(path!).filter(f => f.endsWith('.yaml') && /^(graph_id|apiVersion):/mu.test(readFileSync(path + '/' + f, 'utf8'))).sort().map(f => [f, readTriggerDecl(path + '/' + f, root!)]))); }
  else if (what === 'approve') { decideGraphApproval('scene-asks', more!, 'approved', 'the scene', root); say(await graphTick(path!, { registryRoot: root, mineDir: root + '/mine', deps: { root } })); }
  else say(await graphTick(path!, { startIfIdle: what === 'start', registryRoot: root, mineDir: root + '/mine', ...(more ? { triggerId: 'clock', dedupeKey: more } : {}), deps: { root } }));
} catch (error) { say({ error: String(error).slice(0, 600) }); }
process.exit(0);
`;
interface Said { action?: string; status?: string; runId?: string; error?: string }

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'WEAVE-SWITCH-KEEPS-RUNS', title: 'An install that changes our triggers to Weave loses, doubles and stops no run, and can be taken back', async run(ctx) {
  const home = mkdtempSync(join(tmpdir(), 'weave-switch-')), pack = (id: string): string => join(home, 'versions', id, 'node_modules/elanous'), log = join(home, 'commands.log'), hold = join(home, 'hold');
  try {
    const ours = readdirSync(TRIGGERS).filter(f => f.endsWith('.yaml') && f !== 'recipes.yaml' && isWeave(readFileSync(join(TRIGGERS, f), 'utf8'))).sort(); assert.ok(ours.length > 0, 'no trigger is Weave');
    const share = (from: string, to: string): void => { mkdirSync(to, { recursive: true }); for (const e of readdirSync(from, { withFileTypes: true })) { const a = join(from, e.name), b = join(to, e.name); if (e.isDirectory()) share(a, b); else linkSync(a, b); } };
    for (const id of ['old', 'new']) {
      const at = pack(id); mkdirSync(at, { recursive: true });
      if (id === 'old') cpSync(join(REPO, 'src'), join(at, 'src'), { recursive: true, filter: f => !/\.test\.tsx?$|\/ux-sim\/worlds(\/|$)/u.test(f) }); else share(join(pack('old'), 'src'), join(at, 'src'));
      cpSync(join(REPO, 'graphs'), join(at, 'graphs'), { recursive: true }); for (const f of ['package.json', 'tsconfig.json']) cpSync(join(REPO, f), join(at, f));
      for (const part of ['node_modules', 'apps', 'bin', 'scripts', 'plugins']) symlinkSync(join(REPO, part), join(at, part));
      const dir = join(at, 'graphs/triggers'), names = Object.keys(parse(readFileSync(join(dir, 'recipes.yaml'), 'utf8')) as object);
      // What a command does is the scene's: it writes its name down, waits while it is told to, and is content.
      const script = (name: string): string => `echo '${id} ${name}' >> '${log}'; while [ -e '${hold}' ]; do sleep 0.1; done; echo '{"outcome":"ok"}'`;
      writeFileSync(join(dir, 'recipes.yaml'), stringify({ ...Object.fromEntries([...names, 'scene-look', 'scene-act'].map(name => [name, { command: script(name), timeout_ms: 60_000 }])), 'scene-ask': { approval: 'Go on?' } }));
      for (const f of ours) if (id === 'old') writeFileSync(join(dir, f), oldFormText(readFileSync(join(TRIGGERS, f), 'utf8'), join(TRIGGERS, f)));
      writeFileSync(join(dir, 'scene-asks.yaml'), id === 'old' ? ASKS : weaveFromOldForm(ASKS).text); writeFileSync(join(at, 'tick.ts'), PROGRAM);
    }
    let nth = 0; const fresh = (): string => { const root = join(home, `state-${++nth}`); mkdirSync(root); return root; };
    const env = (root: string): NodeJS.ProcessEnv => ({ ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_CONFIG_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' }), file = (id: string, name: string): string => join(pack(id), 'graphs/triggers', name), args = (id: string, what: string, path: string, root: string, more = ''): string[] => [join(pack(id), 'tick.ts'), what, path, root, more];
    const parsed = (out: string): Said => JSON.parse(out.split('\n').find(l => l.startsWith('RESULT '))?.slice(7) ?? '{"error":"no answer"}') as Said;
    const go = (id: string, what: string, path: string, root: string, more = ''): Said => parsed(execFileSync(process.execPath, args(id, what, path, root, more), { cwd: pack(id), encoding: 'utf8', timeout: 120_000, env: env(root), maxBuffer: 1e8 }));
    const begin = (id: string, path: string, root: string, more = '') => { const child = spawn(process.execPath, args(id, 'start', path, root, more), { cwd: pack(id), env: env(root), stdio: ['ignore', 'pipe', 'ignore'], detached: true }); let out = ''; child.stdout.on('data', x => { out += String(x); }); return { child, said: new Promise<Said>(done => child.on('close', () => done(parsed(out)))) }; };
    const lines = (): string[] => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [], until = async (what: string, yes: () => boolean): Promise<void> => { for (let i = 0; i < 600; i++) { if (yes()) return; await Bun.sleep(100); } throw new Error(`${what} did not happen in a minute`); };
    const wipe = (): void => { rmSync(log, { force: true }); rmSync(hold, { force: true }); };
    // The run that is disturbed below is counted by its one command, so it must be a trigger that ends well with one command when nothing disturbs it.
    let one = ''; for (let i = 0; i < ours.length && !one; i++) { const f = ours[((ctx.seed ?? 1) + i) % ours.length]!; wipe(); if (go('old', 'start', file('old', f), fresh()).status === 'done' && lines().length === 1) one = f; }
    assert.ok(one, 'no trigger ends well with one command');

    // 1. The old package reads the new text, and both registries see the same trigger.
    const dir = (id: string): string => join(pack(id), 'graphs/triggers'), seen = [go('old', 'read', dir('old'), pack('old')), go('new', 'read', dir('new'), pack('new')), go('old', 'read', dir('new'), pack('new'))].map(x => JSON.stringify(x).replaceAll(pack('old'), '').replaceAll(pack('new'), ''));
    assert.ok(!seen[0]!.startsWith('{"error"'), seen[0]!.slice(0, 400)); assert.equal(seen[1], seen[0], 'the registry sees another trigger after the install'); assert.equal(seen[2], seen[0], 'the package of before cannot read the new text');
    // 2. A changed trigger runs in the new package as it did in the old: the same commands, the same end. Many triggers: each seed takes four others.
    const step = Math.ceil(ours.length / 4); for (const f of ours.filter((_, i) => i % step === (ctx.seed ?? 1) % step)) {
      const [was, is] = ['old', 'new'].map(id => { wipe(); const r = go(id, 'start', file(id, f), fresh()); return { status: r.status, commands: lines().map(l => l.slice(4)), said: r }; });
      assert.ok(was!.status === 'done' || was!.status === 'failed', `${f}: ${JSON.stringify(was)}`); // a captain has no facts to decide on in this empty state, in either form
      assert.deepEqual([is!.status, is!.commands], [was!.status, was!.commands], `${f}: ${JSON.stringify([was, is])}`);
    }
    // 3. A run is under way when the package changes: it ends once, and the tick of the new package does not start a second one.
    wipe(); writeFileSync(hold, ''); let root = fresh(); const running = begin('old', file('old', one), root); await until('the first command', () => lines().length === 1);
    const other = go('new', 'start', file('new', one), root).action ?? ''; rmSync(hold); const ended = await running.said; assert.equal(ended.status, 'done', JSON.stringify(ended)); assert.equal(lines().length, 1, `${one}: ${lines().join(', ')} (the second tick: ${other})`);
    // 4. The process dies in the middle of the install, and the new package goes on with the run and its old text.
    const dies = async (from: string, to: string): Promise<void> => {
      wipe(); writeFileSync(hold, ''); const at = fresh(), run = begin(from, file(from, one), at); await until('the command', () => lines().length === 1); process.kill(-run.child.pid!, 'SIGKILL'); await run.said; rmSync(hold);
      let r = go(to, 'start', file(to, one), at); for (let i = 0; i < 40 && (r.action === 'waiting' || /already running/u.test(r.error ?? '')); i++) { await Bun.sleep(2000); /* the lease of a dead process holds for half a minute, as for the clock */ r = go(to, 'start', file(to, one), at); }
      assert.equal(r.status, 'done', `${from} to ${to}, ${one}: ${JSON.stringify(r)}`); assert.equal(readdirSync(join(at, 'graph-runs', one.replace('.yaml', ''))).filter(f => f.endsWith('.json')).length, 1, `${from} to ${to}: a second run was made`);
    };
    await dies('old', 'new');
    // 5. The way back: a run of the new text goes on in the package of before, and the next tick runs the old text.
    await dies('new', 'old'); wipe(); assert.equal(go('old', 'start', file('old', one), fresh()).status, 'done');
    // 6. A run waits for a person while the package changes. The answer moves it on: what it did before is not done again, and the text the person said yes to is the text that runs.
    wipe(); root = fresh(); const asks = go('old', 'start', file('old', 'scene-asks.yaml'), root); assert.equal(asks.status, 'awaiting-approval', JSON.stringify(asks));
    assert.equal(go('new', 'start', file('new', 'scene-asks.yaml'), root).action, 'waiting', 'the new package does not wait for the person'); const yes = go('new', 'approve', file('new', 'scene-asks.yaml'), root, asks.runId); assert.equal(yes.status, 'done', JSON.stringify(yes)); assert.deepEqual(lines(), ['old scene-look', 'old scene-act']);
    // 7. Both packages are called for the same minute of the clock.
    wipe(); writeFileSync(hold, ''); root = fresh(); const twice = [begin('old', file('old', one), root, 'minute-1'), begin('new', file('new', one), root, 'minute-1')]; await until('a command', () => lines().length >= 1); await Bun.sleep(3000); rmSync(hold);
    const both = await Promise.all(twice.map(t => t.said)); assert.equal(lines().length, 1, `${one} ran twice: ${lines().join(', ')}`); assert.equal(both.filter(b => b.status === 'done').length, 1, JSON.stringify(both));
    ctx.recorder.event('weave.switch', { triggers: ours.length, one });
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'an install that changes a trigger to Weave disturbs a run', diff: String(error instanceof Error ? error.message : error).slice(0, 1500) }; }
  finally { rmSync(home, { recursive: true, force: true }); }
} }];
