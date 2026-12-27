import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { recordGreen } from '../../../land-graph/train/main-red-state.js';
import { greenRange, inspectLanding, verifiedGreenMain } from '../../../loops/rail-landing.js';
import { checkMainWebBuild, START_BUILD_SCRIPT, webBuildVerdict } from '../../../land-graph/train/main-web-build.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'START-CHECK-LOADS-THE-SCREEN-SERVER', title: 'The start check starts the els server',
  async run(ctx) {
    const root = ctx.universeRoot, source = join(root, 'source'), bin = join(root, 'bin');
    mkdirSync(join(source, 'bin'), { recursive: true }); mkdirSync(join(source, 'src/loops'), { recursive: true }); mkdirSync(bin, { recursive: true });
    const bun = Bun.which('bun')!;
    writeFileSync(join(bin, 'bun'), `#!/bin/bash\nif [ "$1" = install ]; then exit 0; fi\nexec '${bun}' "$@"\n`, { mode: 0o755 });
    writeFileSync(join(source, 'src/loops/rail-landing-node.ts'), 'export {};');
    const run = (kind: string) => {
      writeFileSync(join(source, 'bin/entry.mjs'), `
if (process.argv.includes('side')) {
  ${kind === 'broken' ? "console.error('ReferenceError: first load error'); console.error('Error: second error'); process.exit(1);" : kind === 'slow' ? 'setInterval(() => {}, 1000);' : `
  const {mkdirSync, writeFileSync} = await import('node:fs');
  const {createServer} = await import('node:net');
  mkdirSync(process.env.ELANOUS_STATE_DIR + '/els', {recursive:true});
  createServer().listen(process.env.ELANOUS_STATE_DIR + '/els/els.sock', () => { writeFileSync('${root}/server-pid', String(process.pid)); writeFileSync('${root}/socket-path', process.env.ELANOUS_STATE_DIR + '/els/els.sock'); });
  `}
}
if (process.argv.includes('nexus')) Bun.serve({port:Number(process.argv[process.argv.indexOf('--port')+1]), fetch:()=>new Response('ok')});
`);
      const tar = execFileSync('tar', ['-cf', '-', '.'], { cwd: source });
      return spawnSync('bash', ['-c', START_BUILD_SCRIPT], { input: tar, encoding: 'utf8', env: { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}`, TMPDIR: root, START_ENTRY: 'bin/entry.mjs', START_STEP_SEC: '8', START_INSTALL_SEC: '30' } }).stdout;
    };
    const red = run('broken');
    assert.equal(webBuildVerdict(red)?.rc, 1, red);
    assert.match(red, /ReferenceError: first load error/); assert.match(red, /START_FAILED els server \(side serve\)/); assert.doesNotMatch(red, /second error/);
    assert.equal(await checkMainWebBuild(join(root, 'state'), 'bad', { changed: () => ['src/a.ts'], clock: () => new Date(), build: async () => webBuildVerdict(red) }, 'start'), 'red');
    const green = run('good'); assert.equal(webBuildVerdict(green)?.rc, 0, green);
    const pid = Number(readFileSync(join(root, 'server-pid'), 'utf8'));
    assert.throws(() => process.kill(pid, 0));
    assert.equal(existsSync(readFileSync(join(root, 'socket-path'), 'utf8')), false);
    const slow = run('slow'); assert.equal(webBuildVerdict(slow), undefined, slow); assert.match(slow, /START_NOTE els server timed out/);
    await realElsInstall(ctx.universeRoot);
    return { ok: true };
  },
}];

// Archive real committed source and run the same script and rail selection used by the installer.
async function realElsInstall(root: string) {
  const repo = join(root, 'real-repo'), state = join(root, 'real-state'), tool = join(root, 'real-bin');
  mkdirSync(tool, { recursive: true });
  const checkout = resolve(import.meta.dir, '../../../..');
  execFileSync('git', ['clone', '-q', '--shared', checkout, repo]);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Scene', '-c', 'user.email=scene@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  const base = git('rev-parse', 'HEAD');
  // Socket paths have a strict OS limit. A short-lived alias still points into this scene's universe.
  const aliasDir = mkdtempSync(join('/tmp', 'els-sim-'));
  const alias = join(aliasDir, 'u'); symlinkSync(root, alias);
  const bun = Bun.which('bun')!;
  const marker = join(root, 'real-server');
  writeFileSync(join(tool, 'bun'), `#!/bin/bash
if [ "$1" = install ]; then ln -s '${resolve(checkout, 'node_modules')}' node_modules; exit $?; fi
if [ "$2" = side ] && [ "$3" = serve ]; then printf '%s\n%s\n' "$$" "$ELANOUS_STATE_DIR/els/els.sock" > '${marker}'; fi
exec '${bun}' "$@"
`, { mode: 0o755 });
  const run = (sha: string) => {
    const tar = join(root, 'commit.tar');
    execFileSync('git', ['archive', '--format=tar', `--output=${tar}`, sha], { cwd: repo });
    const fd = openSync(tar, 'r');
    try {
      const job = spawnSync('bash', ['-c', START_BUILD_SCRIPT], { stdio: [fd, 'pipe', 'pipe'], encoding: 'utf8', timeout: 240_000,
        env: { ...process.env, HOME: root, PATH: `${tool}:${process.env.PATH}`, TMPDIR: alias, START_STEP_SEC: '25', START_INSTALL_SEC: '90' } });
      assert.equal(job.status, 0, job.stderr); return job.stdout;
    } finally { closeSync(fd); rmSync(tar, { force: true }); }
  };
  try {
    const healthy = run(base);
    assert.equal(webBuildVerdict(healthy)?.rc, 0, healthy);
    const [pid, socket] = readFileSync(marker, 'utf8').trim().split('\n');
    assert.throws(() => process.kill(Number(pid), 0)); assert.equal(existsSync(socket!), false);
    const now = new Date(); recordGreen(state, base, now);
    const io = { changed: () => ['src/els/server.ts'], clock: () => new Date(), build: async () => webBuildVerdict(healthy) };
    assert.equal(await checkMainWebBuild(state, base, io, 'start'), 'green');
    const server = join(repo, 'src/els/server.ts');
    writeFileSync(server, readFileSync(server, 'utf8') + "\nthrow new ReferenceError('first real els load error');\n");
    git('add', 'src/els/server.ts'); git('commit', '-qm', 'break els while loading');
    const bad = git('rev-parse', 'HEAD'), broken = run(bad);
    assert.equal(webBuildVerdict(broken)?.rc, 1, broken);
    assert.match(broken, /^first real els load error$/m);
    assert.match(broken, /START_FAILED els server \(side serve\)/);
    recordGreen(state, bad, new Date());
    assert.equal(await checkMainWebBuild(state, bad, { ...io, build: async () => webBuildVerdict(broken) }, 'start'), 'red');
    assert.equal(verifiedGreenMain(state, repo), base);
    assert.equal(greenRange(state, repo, inspectLanding(repo, base, bad)), null);
  } finally { rmSync(aliasDir, { recursive: true, force: true }); }
}
