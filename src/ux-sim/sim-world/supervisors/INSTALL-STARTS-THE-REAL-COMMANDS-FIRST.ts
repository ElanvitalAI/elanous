import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { checkMainWebBuild, START_BUILD_SCRIPT, webBuildPath, webBuildVerdict, webScreenBroken } from '../../../land-graph/train/main-web-build.js';
import { startOnServers } from '../../../land-graph/train/live.js';
import { recordGreen } from '../../../land-graph/train/main-red-state.js';
import { verifiedGreenMain } from '../../../loops/rail-landing.js';
import type { SimWorldScenario } from '../types.js';

const id = 'INSTALL-STARTS-THE-REAL-COMMANDS-FIRST';
const proof = { kind: 'sim', ref: `supervisors/${id}`, status: 'new' } as const;
export const CONTRACT: GoalContract = {
  contract: 'goal-contract@1', goal: id, sim: { device: 'supervisors', status: 'exists' },
  core: [
    { id: 'C1', claim: 'A commit whose mission, world facts, fed kpi or rail evaluation command dies while its files load gets a red start row, and the rail does not install it', security4: 'none', proof },
    { id: 'C2', claim: 'When the chosen server gives no answer, the start check asks another server of the pool in the same round', security4: 'none', proof },
  ],
  edges: [
    { id: 'E1', case: 'A command that starts and answers with its own refusal (an unknown mission id) is not red', expect: 'pinned', proof },
    { id: 'E2', case: 'No server answers: no verdict is written and the last row stays', expect: 'pinned', proof },
    { id: 'E3', case: 'One server says red and a second one says green: the row is green and keeps the first server and its reason', expect: 'fixed', proof },
    { id: 'E4', case: 'One server says red and no second one answers: no verdict is written', expect: 'fixed', proof },
  ],
  universe: [{ id: 'U1', universe: 'test', event: 'Main holds a commit with two files that load each other in the wrong order', proof: { kind: 'synthetic', ref: `eln sim run supervisors/${id}`, status: 'new' } }],
};

export async function startScenes(root: string) {
  const source = join(root, 'source'), bin = join(root, 'bin');
  mkdirSync(join(source, 'bin'), { recursive: true });
  mkdirSync(join(source, 'src/loops'), { recursive: true });
  mkdirSync(bin, { recursive: true });
  const bun = Bun.which('bun')!;
  const failFlag = join(root, 'fail-install');
  writeFileSync(join(bin, 'bun'), `#!/bin/bash\nif [ "$1" = install ]; then\n  if [ -f '${failFlag}' ] && [ "$3" != --ignore-scripts ]; then echo 'error: build failed'; exit 1; fi\n  exit 0\nfi\nexec '${bun}' "$@"\n`, { mode: 0o755 });
  writeFileSync(join(source, 'bin/entry.mjs'), `if (process.argv.includes('world') || process.argv.includes('fed') || process.argv.includes('mission')) await import('../' + process.argv[2] + '.mjs');
if (process.argv.includes('mission')) { console.error('mission not found'); process.exit(1); }
if (process.argv.includes('side')) { const { mkdirSync } = await import('node:fs'); const { createServer } = await import('node:net'); mkdirSync(process.env.ELANOUS_STATE_DIR + '/els', { recursive: true }); createServer().listen(process.env.ELANOUS_STATE_DIR + '/els/els.sock'); }
if (process.argv.includes('nexus')) Bun.serve({ port: Number(process.argv[process.argv.indexOf('--port') + 1]), fetch: () => new Response('ok') });\n`);
  const run = (broken: string, failInstall = false) => {
    if (failInstall) writeFileSync(failFlag, 'yes'); else rmSync(failFlag, { force: true });
    for (const command of ['world', 'mission', 'fed']) writeFileSync(join(source, `${command}.mjs`), command === broken ? "import './a.mjs';\n" : command === 'fed' && broken === 'killed' ? "process.kill(process.pid, 'SIGKILL');\n" : 'export {};\n');
    writeFileSync(join(source, 'src/loops/rail-landing-node.ts'), broken === 'rail' ? "import '../../a.mjs';\n" : 'export const rail = true;\n');
    writeFileSync(join(source, 'a.mjs'), "import './b.mjs'; export const value = 'ready';\n");
    writeFileSync(join(source, 'b.mjs'), "import { value } from './a.mjs'; console.log(value);\n");
    const tar = execFileSync('tar', ['-cf', '-', '.'], { cwd: source });
    const env = { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}`, TMPDIR: root, START_ENTRY: 'bin/entry.mjs', START_STEP_SEC: String(opsNumber('main-red.yaml#start_step_sec', root)), START_INSTALL_SEC: String(opsNumber('main-red.yaml#start_install_sec', root)) };
    // The shell needs time to start the server and read its health response.
    const job = spawnSync('bash', ['-c', START_BUILD_SCRIPT], { input: tar, env, encoding: 'utf8' });
    return job.stdout;
  };
  const red = run('world'), green = run(''), fallback = run('', true);
  assert.equal(webBuildVerdict(red)?.rc, 1, red);
  assert.match(red, /before initialization/);
  for (const command of ['mission', 'fed', 'rail']) assert.equal(webBuildVerdict(run(command))?.rc, 1, command);
  assert.equal(webBuildVerdict(green)?.rc, 0, green);
  assert.equal(webBuildVerdict(fallback)?.rc, 0, fallback);
  assert.match(fallback, /START_NOTE install:.*build failed/);
  const killed = run('killed');
  assert.equal(webBuildVerdict(killed)?.rc, 1, killed);
  assert.match(killed, /ended by a signal/);
  const calls: string[] = [], notes: string[] = [];
  const measured = await startOnServers(['first', 'next'], async host => { calls.push(host); return { out: host === 'first' ? 'START_NOTE no answer' : fallback }; }, (host, line) => notes.push(`${host}: ${line}`));
  assert.deepEqual(calls, ['first', 'next']);
  assert.equal(measured?.rc, 0);
  assert.ok(notes.some(line => line.includes('next: START_NOTE install:') && line.includes('build failed')));
  const state = join(root, 'state');
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Scene', '-c', 'user.email=scene', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  const land = (value: string) => { writeFileSync(join(repo, 'entry'), value); git('add', 'entry'); git('commit', '-qm', value); return git('rev-parse', 'HEAD'); };
  const good = land('good'), mixed = land('mixed'), bad = land('bad'), silent = land('silent'), repair = land('repair');
  const io = { changed: () => ['src/a.ts'], clock: () => new Date(), build: async () => webBuildVerdict(red) };
  assert.equal(await checkMainWebBuild(state, good, { ...io, build: async () => measured }, 'start'), 'green');
  recordGreen(state, good, new Date());
  const ask = (answers: Record<string, string>) => startOnServers(['first', 'first', 'next'], async server => ({ out: answers[server] ?? '' }), (server, line) => notes.push(`${server}: ${line}`));
  const row = () => JSON.parse(readFileSync(webBuildPath(state, 'start'), 'utf8'));
  assert.equal(await checkMainWebBuild(state, mixed, { ...io, build: () => ask({ first: red, next: green }) }, 'start'), 'green');
  recordGreen(state, mixed, new Date());
  assert.equal(verifiedGreenMain(state, repo), mixed);
  assert.equal(row().ok, true);
  assert.equal(row().startFailures[0].host, 'first');
  assert.match(row().startFailures[0].error, /before initialization/);
  assert.match(row().startFailures[0].command, /world facts get workers/);
  assert.equal(await checkMainWebBuild(state, bad, { ...io, build: () => ask({ first: red, next: red }) }, 'start'), 'red');
  assert.equal(row().ok, false);
  assert.deepEqual(row().startFailures.map((failure: { host: string }) => failure.host), ['first', 'next']);
  assert.match(row().startFailures[0].error, /before initialization/);
  const card = failures(state).find(failure => failure.ref === 'main-start-build');
  assert.match(card?.evidence ?? '', /before initialization/);
  assert.match(card?.evidence ?? '', /first/);
  assert.match(card?.evidence ?? '', /next/);
  assert.match(card?.evidence ?? '', /world facts get workers/);
  recordGreen(state, bad, new Date());
  assert.equal(verifiedGreenMain(state, repo), mixed);
  const ancestor = (older: string, newer: string) => spawnSync('git', ['merge-base', '--is-ancestor', older, newer], { cwd: repo }).status === 0;
  assert.equal(webScreenBroken(state, bad, ancestor, 'start'), true, 'The bad commit is in the broken range');
  const before = readFileSync(webBuildPath(state, 'start'), 'utf8');
  assert.equal(await checkMainWebBuild(state, 'later', { ...io, build: () => startOnServers(['first', 'next'], async () => ({ out: '' }), () => {}) }, 'start'), 'unmeasured');
  assert.equal(readFileSync(webBuildPath(state, 'start'), 'utf8'), before);
  assert.equal(await checkMainWebBuild(state, silent, { ...io, build: () => ask({ first: red }) }, 'start'), 'unmeasured');
  assert.equal(readFileSync(webBuildPath(state, 'start'), 'utf8'), before);
  assert.ok(notes.some(line => line.includes('first: Unmeasured after red:') && line.includes('before initialization')));
  assert.ok(notes.some(line => line.includes('next: No start verdict')));
  const most = opsNumber('main-red.yaml#start_servers_max'), many = Array.from({ length: most * 3 }, (_, i) => `silent${i}`), heard: string[] = [], told: string[] = [];
  const quiet = () => startOnServers(many, async server => { heard.push(server); return { out: 'MAIN_TYPES unmeasured no-mirror' }; }, (server, line) => told.push(`${server}: ${line}`));
  assert.equal(await checkMainWebBuild(state, silent, { ...io, build: quiet }, 'start'), 'unmeasured');
  assert.equal(heard.length, most);
  assert.ok(told.some(line => line.includes(`${most} of ${many.length} servers were asked`)));
  assert.ok(told.some(line => line.includes('no-mirror')));
  // The place is free again: the very next check runs and may answer.
  assert.equal(await checkMainWebBuild(state, repair, { ...io, build: async () => measured }, 'start'), 'green');
  recordGreen(state, repair, new Date());
  assert.equal(verifiedGreenMain(state, repo), repair);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INSTALL-STARTS-THE-REAL-COMMANDS-FIRST',
  title: 'Start the real commands and try the next server',
  async run(ctx) { await startScenes(ctx.universeRoot); return { ok: true }; },
}];
