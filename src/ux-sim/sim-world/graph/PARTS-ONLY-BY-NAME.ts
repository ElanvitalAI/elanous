// PARTS-ONLY-BY-NAME. A graph that is not ours calls the parts of ours that weave-owner-save.yaml names, and no others, whichever way it is started.
// The parts here are harmless stand-ins in a copy of this package: each one only leaves a mark in the folder of the scene.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..'), SAID = /cannot be used here/u;
const CONTRACT = 'contract: { inputs: [ask, context, prior], tools: none, outputs: [result, evidence, undo] }', EXITS = 'map: { done: done, rework: failed, needs-human: failed, failed: failed }';
const OUT = '{"outcome":"done","result":{},"evidence":{},"undo":"none"}';
const part = (id: string, node: string): string => `graph_id: ${id}
version: 1
entry_node: act
terminal_nodes: [done, rework, needs-human, failed]
unit: { inputs: [ask, context, prior], outputs: [result, evidence, undo], exits: [done, rework, needs-human, failed] }
nodes:
  - { node_id: act, ${node}, max_visits: 1, ${CONTRACT} }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: rework, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: needs-human, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: act, on: outcome, map: { done: done, rework: rework, needs-human: needs-human, failed: failed } }
`;
const calls = (call: string): string => `kind: subgraph, recipe: none, call: ${call}@1, budget: { inner_steps: 9 }`;
const weave = (call: string): string => `apiVersion: elanous.dev/graph/v2
graph: { id: theirs, version: 1.0.0, layer: flow, purpose: Not ours }
entry: act
terminal: [done, failed]
nodes:
  - { id: act, call: '${call}@1', ${CONTRACT}, budget: { inner_steps: 9 } }
edges:
  - { from: act, on: outcome, ${EXITS} }
`;
const old = (node: string, head = ''): string => `graph_id: theirs
version: 1
launcher: graph-run
${head}entry_node: act
terminal_nodes: [done, failed]
nodes:
  - { node_id: act, max_visits: 1, ${node}, ${CONTRACT} }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: act, on: outcome, ${EXITS} }
`;
/** Runs in the package copy, one process for each way in, as an installed Elanous does. */
const PROGRAM = `import { readFileSync } from 'node:fs';
const [way, file, root, more] = process.argv.slice(2);
const input = { ask: 'x', context: {}, prior: {} };
const end = said => { console.log('SAID ' + JSON.stringify(said)); process.exit(0); };
const told = r => end({ status: r.status, id: r.runId, said: [r.reason, ...(r.nodes ?? []).map(n => n.error)].filter(Boolean).join(' / ') });
try {
  const { runGraph } = await import('./src/graph-runner/runner.ts'), quiet = { quiet: true, routeGraphEvents: false, deps: { root } };
  if (way === 'run') told(await runGraph(file, { ...quiet, input }));
  if (way === 'made') told(await runGraph(file, { ...quiet, input, madeByUs: true }));
  if (way === 'resume') told(await runGraph(file, { ...quiet, resumeRunId: more.split(':')[1], resumeGraphId: more.split(':')[0], fromNodeId: 'act' }));
  if (way === 'tick') { const { graphTick } = await import('./src/graph-runner/graph-tick.ts'); end({ said: JSON.stringify(await graphTick(file, { startIfIdle: true, input, deps: { root } })) }); }
  if (way === 'save' || way === 'share') {
    const { handleGraphsMutation } = await import('./src/nexus/api/graphs-api.ts'), text = readFileSync(file, 'utf8'), id = /graph_id: (\\S+)/u.exec(text)[1], ask = (method, at, body, by) => handleGraphsMutation(at, new Request('http://x' + at, { method, body: JSON.stringify(body) }), {}, by ?? null);
    const r = await (way === 'share' ? ask('PUT', '/v1/graphs/' + id + '/yaml', { yaml: text }, { peerToken: 'p' }) : more === 'again' ? ask('PUT', '/v1/graphs/' + id + '/yaml', { yaml: text }) : ask('POST', '/v1/graphs', { id, yaml: text }));
    end({ status: String(r.status), said: await r.text() });
  }
  if (way === 'editor') {
    const { handleGraphRunStart, handleGraphRunGet } = await import('./src/graph-runner/graph-run-api.ts'), start = handleGraphRunStart(file, { root }), { runId, ...no } = await start.json(); if (!runId) end({ said: JSON.stringify(no) });
    for (;;) { const v = await handleGraphRunGet(file, runId, { root }).json(); if (v.status !== 'starting' && v.status !== 'running') end({ status: v.status, id: runId, said: [v.error, ...v.nodes.map(n => n.error)].filter(Boolean).join(' / ') }); await new Promise(r => setTimeout(r, 100)); }
  }
  if (way === 'plugin') { const { createDashboardGraphRouteDispatcher } = await import('./src/dashboard/plugin-route-adapter.ts'); told(await createDashboardGraphRouteDispatcher(quiet)('theirs', 'theirs', file, input, { verifiedOwner: { id: 'member' } })); }
  if (way === 'play') { const { playWeave } = await import('./src/graph-v2/play/play.ts'); const r = await playWeave({ yaml: readFileSync(file, 'utf8'), root }); end({ said: JSON.stringify(r) }); }
} catch (e) { end({ status: 'threw', said: String(e) }); }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'PARTS-ONLY-BY-NAME', title: 'A graph that is not ours calls the parts of ours by the list only, on every way in and at every depth; our own graphs call what they did', async run(ctx) {
  const home = mkdtempSync(join(tmpdir(), 'parts-')), pack = (id: string): string => join(home, 'versions', id, 'node_modules/elanous'), now = pack('new'), before = pack('old'), root = ctx.universeRoot, mark = join(root, 'mark');
  try {
    mkdirSync(now, { recursive: true });
    for (const name of ['src', 'graphs', 'bin', 'scripts', 'plugins', 'package.json', 'tsconfig.json']) cpSync(join(REPO, name), join(now, name), { recursive: true, filter: from => !/\.test\.tsx?$/u.test(from) });
    for (const name of ['node_modules', 'apps']) symlinkSync(join(REPO, name), join(now, name));
    const units = join(now, 'graphs/units'), put = (file: string, text: string): string => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); return file; };
    appendFileSync(join(units, 'recipes.yaml'), `\nscene-mark:\n  command: 'test ! -e ${root}/wait && touch ${mark} && echo ${JSON.stringify(OUT).slice(1, -1).replace(/^/u, '"').replace(/$/u, '"')}'\n  timeout_ms: 30000\n`);
    put(join(units, 'scene-part.yaml'), part('scene-part', "kind: agent, recipe: 'cmd:scene-mark'"));
    put(join(units, 'scene-outer.yaml'), part('scene-outer', calls('scene-part')));
    // An open part that itself calls a closed one: the name on the list does not open what is behind it.
    put(join(units, 'verbs/remember.yaml'), part('verb-remember', calls('scene-part')));
    // The owner's own: a part marked `owner`.
    put(join(units, 'verbs/verify.yaml'), part('verb-verify', "kind: agent, recipe: 'cmd:scene-mark'"));
    put(join(units, 'verbs/research.yaml'), part('verb-research', "kind: agent, recipe: 'cmd:scene-mark'")); cpSync(join(units, 'recipes.yaml'), join(units, 'verbs/recipes.yaml'));
    put(join(before, 'graphs/units/scene-old.yaml'), part('scene-old', "kind: agent, recipe: 'cmd:scene-mark'")); cpSync(join(units, 'recipes.yaml'), join(before, 'graphs/units/recipes.yaml'));
    const program = put(join(now, 'way.ts'), PROGRAM), env = { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_RUNTIME_ROOT: now };
    const theirs = (folder: string, text: string): string => { const file = join(root, folder, 'graph.yaml'); put(join(root, folder, 'recipes.yaml'), '{}\n'); return put(file, text); };
    interface Said { status?: string; id?: string; said: string }
    const go = (way: string, file: string, more = ''): Said & { ran: boolean } => {
      rmSync(mark, { force: true });
      const out = execFileSync(process.execPath, [program, way, file, root, more], { cwd: now, env, encoding: 'utf8', timeout: 240_000, stdio: ['ignore', 'pipe', 'pipe'] }), line = out.split('\n').find(l => l.startsWith('SAID '));
      return { ...JSON.parse(line!.slice(5)) as Said, ran: existsSync(mark) };
    };
    const refused = (what: string, r: Said & { ran: boolean }): void => {
      assert.equal(r.ran, false, `${what}: the command ran`); assert.match(r.said, SAID, `${what}: nobody is told`); assert.doesNotMatch(r.said, /scene-|verb-|handler|weave-owner-save/u, `${what}: it names the part`); ctx.recorder.event('refused', { what });
    };

    // Both forms, called straight, through another part, and through a part that is on the list.
    for (const [form, text] of [['weave', weave], ['old form', (call: string) => old(calls(call))]] as const)
      for (const call of ['scene-part', 'scene-outer', 'verb-remember', 'verb-verify', 'verb-watch', 'verb-make-doc', 'verb-execute', 'organ:elanous-design']) if (!(call.startsWith('organ:') && form === 'weave')) refused(`${form} → ${call}`, go('run', theirs(`${form}-${call.replace(':', '-')}`.replace(' ', '-'), text(call))));
    refused('a part of its own that calls ours', (put(join(root, 'nested/units/mine.yaml'), part('mine', calls('scene-part'))), go('run', theirs('nested', old(calls('mine'))))));
    refused('a handler of ours by its name', go('run', theirs('handler', old("kind: agent, recipe: 'handler:organ-unit'"))));
    // Told at the start, not half way: a step of its own that comes before the call does not run either.
    const twoSteps = theirs('two-steps', old(calls('scene-part')).replace('entry_node: act', 'entry_node: first').replace('nodes:\n', `nodes:\n  - { node_id: first, kind: agent, recipe: 'cmd:first', max_visits: 1, ${CONTRACT} }\n`).replace('edges:\n', 'edges:\n  - { from: first, to: act }\n'));
    put(join(root, 'two-steps/recipes.yaml'), `first:\n  command: 'touch ${mark}'\n  timeout_ms: 30000\n`); refused('a step of its own before the call', go('run', twoSteps));
    refused('a graph that says it is ours', go('run', theirs('says', old(calls('scene-part'), 'madeByUs: true\nours: true\n'))));

    // The ways in: a schedule, a plugin, Play, the command line (the real one, with a part that has no stand-in; it is refused before the first step).
    refused('a schedule', go('tick', theirs('schedule', weave('scene-part'))));
    refused('a plugin', go('plugin', theirs('plugins/theirs/graphs', weave('scene-part'))));
    refused('Play', go('play', theirs('play', weave('scene-part'))));
    rmSync(mark, { force: true });
    const said = spawnElanousSync(['--config-dir', join(root, 'config'), 'graph', 'run', theirs('cli', weave('verb-execute')), '--input', '{"ask":"x","context":{},"prior":{}}'], { cwd: REPO, stateDir: root, env: { ...env, ELANOUS_RUNTIME_ROOT: REPO }, encoding: 'utf8', timeout: 240_000 }), cli = `${said.stdout}${said.stderr}`;
    refused('eln graph run', { said: (SAID.exec(cli) ?? [cli.slice(-600)])[0]!, ran: existsSync(mark) });

    // A part of a package that was installed here before.
    symlinkSync(join(before, 'graphs/units'), join(root, 'older-units')); const older = theirs('older', old(calls('scene-old'))); symlinkSync(join(root, 'older-units'), join(root, 'older/units'));
    refused('a part of an older install', go('run', older));

    // Runs that go on. A run of the version before this one has no line about its parts; the state is the one that version wrote.
    const wait = join(root, 'wait'), state = (graph: string, id: string): string => { const dir = join(root, 'graph-runs', graph), name = readdirSync(dir).find(n => n.includes(id) && n.endsWith('.json'))!; return join(dir, name); };
    const stopped = (file: string, graph: string, before: (s: Record<string, unknown>) => void): string => { writeFileSync(wait, ''); const r = go('made', file); rmSync(wait); assert.equal(r.status, 'failed', r.said); const at = state(graph, r.id!), s = JSON.parse(readFileSync(at, 'utf8')) as Record<string, unknown>; before(s); writeFileSync(at, JSON.stringify(s)); return `${graph}:${r.id}`; };
    const long = theirs('goes-on', weave('scene-part')); refused('a run that goes on', go('resume', long, stopped(long, 'theirs', s => { delete s.callsParts; })));
    const alone = join(units, 'scene-part.yaml'); refused('the part alone, after a graph that is not ours had called it', go('resume', alone, stopped(alone, 'scene-part', s => { delete s.callsParts; s.foreignCaller = true; s.parentRunId = 'theirs'; })));
    const mine = theirs('made-goes-on', weave('scene-part')); const on = go('resume', mine, stopped(mine, 'theirs', () => {})); assert.deepEqual([on.status, on.ran], ['done', true], `a graph we made does not go on: ${on.said}`);

    // Open: a part on the list, our own graph, and a graph our code made. The same texts as above.
    const open = (what: string, r: Said & { ran: boolean }): void => { assert.equal(r.ran, true, `${what}: ${r.said}`); ctx.recorder.event('ran', { what }); };
    open('a part on the list, weave', go('run', theirs('list', weave('verb-research')))); open('a part on the list, old form', go('run', theirs('list-old', old(calls('verb-research')))));
    for (const call of ['scene-part', 'scene-outer', 'verb-remember', 'verb-verify']) open(`our graph → ${call}`, go('run', put(join(now, 'graphs/work', `scene-${call}.yaml`), old(calls(call)).replace('theirs', `ours-${call}`))));
    open('a graph our code made', go('made', theirs('made', weave('scene-outer'))));
    // The owner's own graph: he saved it in our window. The door that saved it says so, for this place and this text.
    const mineDir = join(root, 'graphs'), named = (id: string, call: string): string => old(calls(call)).replace('graph_id: theirs', `graph_id: ${id}`), draft = (id: string, call: string): string => put(join(root, 'drafts', `${id}.yaml`), named(id, call)), at = (id: string): string => join(mineDir, `${id}.yaml`);
    const save = (id: string, call: string, more = ''): string => { const r = go('save', draft(id, call), more); assert.match(r.status!, /^20[01]$/u, r.said); return at(id); };
    const own = save('own-verify', 'verb-verify'); put(join(mineDir, 'recipes.yaml'), '{}\n');
    open('saved in the window', go('run', own)); open('saved in the window, a schedule', go('tick', own)); 
    // The run button gives no values, so the run ends at the part for want of its question: it is past the door.
    assert.match(go('editor', 'own-verify').said, /unit input missing/u, 'saved in the window, the run button');
    refused('the same text in another place', go('run', theirs('copied', readFileSync(own, 'utf8'))));
    refused('saved in the window, a part that is never open', go('run', save('own-closed', 'scene-part')));
    const later = stopped(own, 'own-verify', s => { s.callsParts = 'owner'; }); open('saved in the window, a run that goes on', go('resume', own, later));
    refused('not saved in the window, a run that goes on', go('resume', own, stopped(own, 'own-verify', s => { s.callsParts = 'listed'; })));
    appendFileSync(own, '# changed outside\n'); refused('changed outside the window', go('run', own));
    save('own-verify', 'verb-verify', 'again'); open('saved again', go('run', own));
    put(at('dropped'), named('dropped', 'verb-verify')); refused('a file that was put there', go('run', at('dropped'))); refused('a file that was put there, the run button', go('editor', 'dropped'));
    save('dropped', 'verb-verify', 'again'); open('… after its owner saved it', go('run', at('dropped')));
    assert.equal(go('share', draft('own-verify', 'verb-verify')).status, '200'); const theirsNow = `${named('own-verify', 'verb-verify')}# by a peer\n`; put(join(root, 'drafts/own-verify.yaml'), theirsNow); assert.equal(go('share', join(root, 'drafts/own-verify.yaml')).status, '200'); refused('saved by a peer', go('run', own));
    // Saved before there were such lines: what the door had left then is the versions beside the file.
    const early = save('early', 'verb-verify'); rmSync(join(root, 'graph-owner-saves'), { recursive: true }); open('saved before this version', go('run', early)); appendFileSync(early, '# changed outside\n'); refused('saved before this version, then changed outside', go('run', early));
    const drawn = go('play', theirs('draft', weave('verb-verify'))); assert.equal(drawn.ran, false, 'Play ran a real command'); assert.match(drawn.said, /"ok":true/u, drawn.said.slice(0, 600));
    // Play of a graph of ours goes through, and the command of the part is a stand-in there.
    const ours = put(join(now, 'graphs/work/scene-play.yaml'), weave('scene-part').replace('theirs', 'ours-play')), played = go('play', ours); assert.equal(played.ran, false, 'Play ran a real command'); assert.doesNotMatch(played.said, SAID, 'Play refuses our own graph'); assert.match(played.said, /"ok":true/u, played.said.slice(0, 600));
    return { ok: true };
  } finally { rmSync(home, { recursive: true, force: true }); }
} }];
