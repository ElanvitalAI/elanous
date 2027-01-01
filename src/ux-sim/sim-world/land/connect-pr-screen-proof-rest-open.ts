// CONNECT-PR-SCREEN-PROOF-REST-OPEN — The door that opens a pull request attaches a picture of the changed screen from that PR commit.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { runGhCliWithResult } from '../../../git-fs/gh-cli.js';
import {
  firstScreenFile,
  isPngBytes,
  isScreenChange,
  screenProofForPr,
  screenProofMarkdown,
  sensitiveTags,
  type CaptureDevice,
} from '../../../worker/pr-screen-proof.js';
import { simWorldScenarios as fleetRestC2 } from '../fleet/pr-screen-proof-rest-c2.js';
import type { SimWorldRecorder, SimWorldScenario } from '../types.js';

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/** Build a valid 1x1 RGB PNG carrying a `screen-sha256` tEXt chunk of the rendered HTML. */
function makeRenderedScreenPng(renderedDigest: string): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const idat = deflateSync(Buffer.from([0, 0x1d, 0x27, 0x51]));
  const text = Buffer.from(`screen-sha256\0${renderedDigest}`, 'utf8');
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('tEXt', text), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CONNECT-PR-SCREEN-PROOF-REST-OPEN',
    title: 'The door that opens a pull request attaches a picture of the changed screen from that PR commit',
    async run(ctx) {
      // E1: keep what CONNECT-PR-SCREEN-PROOF already has on main — verify all prior events and baseline rules.
      const priorEvents: Array<{ kind: string; data?: Readonly<Record<string, unknown>> }> = [];
      const spyRecorder: SimWorldRecorder = {
        ...ctx.recorder,
        event(kind, data) {
          priorEvents.push({ kind, data });
          ctx.recorder.event(kind, data);
        },
      };
      const prior = await fleetRestC2[0]!.run({ ...ctx, recorder: spyRecorder });
      assert.equal(prior.ok, true);
      const priorPrEvents = priorEvents.filter(e => e.kind === 'screen-proof' && typeof e.data?.pr === 'number');
      assert.deepEqual(priorPrEvents.map(e => [e.data?.pr, e.data?.attached, e.data?.reason]), [[101, true, 'attached'], [102, false, 'no-screen-change'], [103, false, 'sensitive:login'], [104, false, 'picture-not-from-pr-commit'], [105, false, 'sensitive:key,token'], [106, false, 'sensitive:person'], [107, false, 'capture-unavailable']]);
      assert.deepEqual(
        priorEvents.find(e => e.kind === 'commit-proof')?.data,
        { exact: 'attached', stale: 'picture-not-from-pr-commit' },
      );
      assert.equal(isScreenChange(['apps/web/Home.tsx']), true);
      assert.equal(isScreenChange(['src/kit/text.ts']), false);
      assert.equal(firstScreenFile(['src/kit/text.ts', 'apps/web/Home.tsx']), 'apps/web/Home.tsx');
      assert.deepEqual(sensitiveTags({ fromCommit: 'a'.repeat(40), bytes: 10, tags: ['ok', 'login'] }), ['login']);
      const baseProof = screenProofForPr(
        { number: 42, head: 'a'.repeat(40), files: ['apps/web/Home.tsx'] },
        { captureAtCommit: c => ({ fromCommit: c, bytes: 23, tags: [] }) },
      );
      assert.equal(
        screenProofMarkdown(baseProof),
        `![screen proof of PR #42](${'a'.repeat(40)}.png) — 23 bytes, taken at ${'a'.repeat(12)} (apps/web/Home.tsx)`,
      );

      const root = join(ctx.universeRoot, 'connect-pr-screen-proof');
      const repo = join(root, 'repo');
      const captureDir = join(root, 'captures');
      const stateDir = join(root, 'state');
      const binDir = join(root, 'bin');
      const logFile = join(root, 'gh-calls.json');
      for (const d of [repo, captureDir, stateDir, binDir]) mkdirSync(d, { recursive: true });
      writeFileSync(logFile, '[]');

      git(repo, ['init', '-q', '-b', 'main']);
      git(repo, ['config', 'user.email', 'sim@elanous.local']);
      git(repo, ['config', 'user.name', 'Sim']);
      writeFileSync(join(repo, 'README.md'), 'init\n');
      git(repo, ['add', 'README.md']);
      git(repo, ['commit', '-q', '-m', 'init']);

      // Branch 1: screen change.
      git(repo, ['checkout', '-q', '-b', 'feat/home-screen']);
      mkdirSync(join(repo, 'apps/desktop/src/views'), { recursive: true });
      writeFileSync(join(repo, 'apps/desktop/src/views/Home.tsx'), 'export const Home = () => null;\n');
      git(repo, ['add', 'apps/desktop/src/views/Home.tsx']);
      git(repo, ['commit', '-q', '-m', 'add Home view']);
      const screenHead = git(repo, ['rev-parse', '--verify', 'HEAD']);

      // Branch 2: non-screen change.
      git(repo, ['checkout', '-q', 'main']);
      git(repo, ['checkout', '-q', '-b', 'feat/no-screen']);
      mkdirSync(join(repo, 'src/kit'), { recursive: true });
      writeFileSync(join(repo, 'src/kit/text.ts'), 'export const x = 1;\n');
      git(repo, ['add', 'src/kit/text.ts']);
      git(repo, ['commit', '-q', '-m', 'non-screen change']);

      // Fake gh binary that records PR creation calls (both `pr create` and REST `POST pulls`) and answers `git/ref` & `contents` API calls.
      const fakeGh = join(binDir, 'gh');
      writeFileSync(
        fakeGh,
        `#!/usr/bin/env bun
import { readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'api' && !args.includes('-X') && args.some(a => a.includes('/git/ref/heads/'))) {
  process.stdout.write(JSON.stringify({ object: { sha: ${JSON.stringify(screenHead)} } }));
  process.exit(0);
}
if (args[0] === 'api' && args.some(a => a.includes('/contents/.elanous/screen-proofs/'))) {
  if (!args.includes('-X')) {
    process.stderr.write('Not Found');
    process.exit(1);
  }
  const inputIdx = args.indexOf('--input');
  const payload = JSON.parse(readFileSync(args[inputIdx + 1], 'utf8'));
  const endpoint = args.find(a => a.startsWith('repos/')) ?? '';
  const htmlUrl = 'https://github.com/' + endpoint.replace(/^repos\\//, '').replace('/contents/', '/blob/' + payload.branch + '/');
  process.stdout.write(JSON.stringify({ content: { html_url: htmlUrl } }));
  process.exit(0);
}
const calls = JSON.parse(readFileSync(${JSON.stringify(logFile)}, 'utf8'));
const bodyFileIdx = args.indexOf('--body-file');
const bodyFileText = bodyFileIdx >= 0 && args[bodyFileIdx + 1] ? readFileSync(args[bodyFileIdx + 1], 'utf8') : null;
const inputIdx = args.indexOf('--input');
const restPayload = inputIdx >= 0 && args[inputIdx + 1] ? JSON.parse(readFileSync(args[inputIdx + 1], 'utf8')) : null;
calls.push({ args, bodyFileText, restPayload });
writeFileSync(${JSON.stringify(logFile)}, JSON.stringify(calls));
const url = 'https://github.com/org/repo/pull/' + (41 + calls.length);
if (args[0] === 'api' && restPayload) {
  process.stdout.write(JSON.stringify({ html_url: url }) + '\\n');
} else {
  process.stdout.write(url + '\\n');
}
`,
      );
      chmodSync(fakeGh, 0o755);

      const baseEnv: NodeJS.ProcessEnv = {
        ...process.env,
        ELANOUS_SCREEN_PROOF_DIR: captureDir,
        ELANOUS_SCREEN_PROOF_CHROME: 'off',
        ELANOUS_PR_CREATE_GATE: 'off',
        ELANOUS_DISABLE_DUP_PR_SUPERSEDE: '1',
        ELANOUS_STATE_DIR: stateDir,
        ELANOUS_STATE_DIR_SOURCE: 'explicit',
      };

      // C1: valid PNG capture for the PR's exact commit attaches to --body through the governed PR door.
      const homePng = makeRenderedScreenPng(createHash('sha256').update(`home:${screenHead}`).digest('hex'));
      writeFileSync(join(captureDir, `${screenHead}.png`), homePng);
      writeFileSync(join(captureDir, `${screenHead}.tags.json`), JSON.stringify({ tags: [] }));

      const r1 = runGhCliWithResult(
        ['pr', 'create', '--title', 'feat(ui): home (CONNECT-PR-SCREEN-PROOF-REST-OPEN)', '--body', 'Summary', '--head', 'feat/home-screen', '--base', 'main'],
        { cwd: repo, env: baseEnv, bin: fakeGh },
      );
      assert.equal(r1.ok, true);
      const calls1 = JSON.parse(readFileSync(logFile, 'utf8')) as Array<{ args: string[]; bodyFileText: string | null }>;
      assert.equal(calls1.length, 1);
      const body1 = calls1[0]!.args[calls1[0]!.args.indexOf('--body') + 1]!;
      const expectedLine = `![screen proof](${screenHead}.png) — ${homePng.byteLength} bytes, taken at ${screenHead.slice(0, 12)} (apps/desktop/src/views/Home.tsx)`;
      assert.equal(body1.includes(expectedLine), true);

      // Idempotent --body-file injection.
      const bodyFile = join(root, 'body.md');
      writeFileSync(bodyFile, 'From file\\n');
      const r2 = runGhCliWithResult(
        ['pr', 'create', '--title', 'feat(ui): home (CONNECT-PR-SCREEN-PROOF-REST-OPEN)', '--body-file', bodyFile, '--head', 'feat/home-screen', '--base', 'main'],
        { cwd: repo, env: baseEnv, bin: fakeGh },
      );
      assert.equal(r2.ok, true);
      const calls2 = JSON.parse(readFileSync(logFile, 'utf8')) as Array<{ args: string[]; bodyFileText: string | null }>;
      assert.equal(calls2[1]!.bodyFileText!.includes(expectedLine), true);

      // U1: REST door through the shipped entry (`runGhCliWithResult` with GraphQL resting and `gh` on PATH).
      mkdirSync(join(stateDir, 'gh-governor'), { recursive: true });
      writeFileSync(
        join(stateDir, 'gh-governor', 'cooldown-graphql.json'),
        JSON.stringify({ until: Date.now() + 60_000, at: Date.now(), durationSec: 60, reason: 'sim', firstHitBy: 'sim', label: 'graphql', hits: 1 }),
      );
      const prevStateDir = process.env.ELANOUS_STATE_DIR;
      const prevStateDirSource = process.env.ELANOUS_STATE_DIR_SOURCE;
      process.env.ELANOUS_STATE_DIR = stateDir;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      try {
        const rRest = runGhCliWithResult(
          ['pr', 'create', '-R', 'org/repo', '--title', 'feat(ui): home (CONNECT-PR-SCREEN-PROOF-REST-OPEN)', '--body', 'Rest body', '--head', 'feat/home-screen', '--base', 'main'],
          { cwd: repo, env: { ...baseEnv, PATH: `${binDir}:${process.env.PATH ?? ''}` } },
        );
        assert.equal(rRest.ok, true);
        assert.equal(rRest.stdout.toString('utf8').trim(), 'https://github.com/org/repo/pull/44');
      } finally {
        if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevStateDir;
        if (prevStateDirSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
        else process.env.ELANOUS_STATE_DIR_SOURCE = prevStateDirSource;
      }
      const callsRest = JSON.parse(readFileSync(logFile, 'utf8')) as Array<{ args: string[]; restPayload: { body?: string } | null }>;
      assert.equal(callsRest[2]!.args[0], 'api');
      assert.equal(callsRest[2]!.args.includes('repos/org/repo/pulls'), true);
      const expectedRestLine = `![screen proof](https://github.com/org/repo/blob/elanous/screen-proofs/.elanous/screen-proofs/${screenHead}.png?raw=true) — ${homePng.byteLength} bytes, taken at ${screenHead.slice(0, 12)} (apps/desktop/src/views/Home.tsx)`;
      assert.equal(callsRest[2]!.restPayload?.body?.includes(expectedRestLine), true);

      // Non-screen PR attaches no picture.
      const r3 = runGhCliWithResult(
        ['pr', 'create', '--title', 'chore: text', '--body', 'No screen', '--head', 'feat/no-screen', '--base', 'main'],
        { cwd: repo, env: baseEnv, bin: fakeGh },
      );
      assert.equal(r3.ok, true);
      const calls3 = JSON.parse(readFileSync(logFile, 'utf8')) as Array<{ args: string[] }>;
      const body3 = calls3[3]!.args[calls3[3]!.args.indexOf('--body') + 1]!;
      assert.equal(body3.startsWith('No screen'), true);
      assert.equal(body3.includes('![screen proof'), false);

      // Stale picture from another commit is refused.
      const staleDevice: CaptureDevice = {
        captureAtCommit: () => ({ fromCommit: '0'.repeat(40), bytes: 15, tags: [] }),
      };
      const r4 = runGhCliWithResult(
        ['pr', 'create', '--title', 'feat(ui): stale', '--body', 'Stale check', '--head', 'feat/home-screen', '--base', 'main'],
        { cwd: repo, env: baseEnv, bin: fakeGh, screenProofDevice: staleDevice },
      );
      assert.equal(r4.ok, true);
      const calls4 = JSON.parse(readFileSync(logFile, 'utf8')) as Array<{ args: string[] }>;
      const body4 = calls4[4]!.args[calls4[4]!.args.indexOf('--body') + 1]!;
      assert.equal(body4.startsWith('Stale check'), true);
      assert.equal(body4.includes('![screen proof'), false);

      // Unreadable / corrupt tags.json is refused (never treated as empty tags).
      writeFileSync(join(captureDir, `${screenHead}.tags.json`), '{corrupt json');
      const r5 = runGhCliWithResult(
        ['pr', 'create', '--title', 'feat(ui): corrupt tags', '--body', 'Unread check', '--head', 'feat/home-screen', '--base', 'main'],
        { cwd: repo, env: baseEnv, bin: fakeGh },
      );
      assert.equal(r5.ok, true);
      const calls5 = JSON.parse(readFileSync(logFile, 'utf8')) as Array<{ args: string[] }>;
      const body5 = calls5[5]!.args[calls5[5]!.args.indexOf('--body') + 1]!;
      assert.equal(body5.startsWith('Unread check'), true);
      assert.equal(body5.includes('![screen proof'), false);

      // Branch 3: screen change with NO pre-captured file — must be captured by browser camera at exact commit.
      git(repo, ['checkout', '-q', 'main']);
      git(repo, ['checkout', '-q', '-b', 'feat/camera-screen']);
      mkdirSync(join(repo, 'apps/desktop/src/views'), { recursive: true });
      const committedCameraCode = 'export const CameraScreen = () => "camera-v1";\n';
      writeFileSync(join(repo, 'apps/desktop/src/views/CameraScreen.tsx'), committedCameraCode);
      git(repo, ['add', 'apps/desktop/src/views/CameraScreen.tsx']);
      git(repo, ['commit', '-q', '-m', 'add CameraScreen view']);
      const cameraHead = git(repo, ['rev-parse', '--verify', 'HEAD']);
      // Dirty working-tree change on CameraScreen.tsx must NEVER be captured instead of cameraHead.
      writeFileSync(join(repo, 'apps/desktop/src/views/CameraScreen.tsx'), 'export const CameraScreen = () => "dirty-uncommitted";\n');
      const expectedCameraHtml = `<!doctype html><html><head><meta charset="utf-8"><title>apps/desktop/src/views/CameraScreen.tsx @ ${cameraHead.slice(0, 12)}</title></head><body><h1>apps/desktop/src/views/CameraScreen.tsx (${cameraHead.slice(0, 12)})</h1><pre><code>export const CameraScreen = () =&gt; &quot;camera-v1&quot;;\n</code></pre></body></html>\n`;
      const expectedCameraHtmlSha = createHash('sha256').update(expectedCameraHtml).digest('hex');

      // Fake headless Chrome binary in ctx.universeRoot that renders committed HTML to a valid PNG carrying screen-sha256.
      const cameraLogFile = join(root, 'chrome-calls.json');
      writeFileSync(cameraLogFile, '[]');
      const fakeChrome = join(binDir, 'chrome');
      writeFileSync(
        fakeChrome,
        `#!/usr/bin/env bun
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
const args = process.argv.slice(2);
const shotArg = args.find(a => a.startsWith('--screenshot='));
const target = args[args.length - 1] ?? '';
const html = target.startsWith('file://') ? readFileSync(fileURLToPath(target), 'utf8') : '';
const digest = createHash('sha256').update(html).digest('hex');
const calls = JSON.parse(readFileSync(${JSON.stringify(cameraLogFile)}, 'utf8'));
calls.push({ args, target, hasCommittedCode: html.includes('camera-v1'), hasDirtyCode: html.includes('dirty-uncommitted'), digest });
writeFileSync(${JSON.stringify(cameraLogFile)}, JSON.stringify(calls));
if (shotArg) {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); table[n] = c >>> 0; }
  const crc32 = (b: Buffer) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = table[(c ^ b[i]!) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t: string, d: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length, 0); const tb = Buffer.from(t, 'ascii'); const cb = Buffer.alloc(4); cb.writeUInt32BE(crc32(Buffer.concat([tb, d])), 0); return Buffer.concat([l, tb, d, cb]); };
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  const png = Buffer.concat([sig, chunk('IHDR', ihdr), chunk('tEXt', Buffer.from('screen-sha256\\0' + digest, 'utf8')), chunk('IDAT', deflateSync(Buffer.from([0, 0x1d, 0x27, 0x51]))), chunk('IEND', Buffer.alloc(0))]);
  writeFileSync(shotArg.slice('--screenshot='.length), png);
}
`,
      );
      chmodSync(fakeChrome, 0o755);

      const cameraEnv: NodeJS.ProcessEnv = {
        ...baseEnv,
        ELANOUS_SCREEN_PROOF_CHROME: fakeChrome,
      };
      const r6 = runGhCliWithResult(
        ['pr', 'create', '--title', 'feat(ui): camera', '--body', 'Camera check', '--head', 'feat/camera-screen', '--base', 'main'],
        { cwd: repo, env: cameraEnv, bin: fakeGh },
      );
      assert.equal(r6.ok, true);
      const chromeCalls = JSON.parse(readFileSync(cameraLogFile, 'utf8')) as Array<{ args: string[]; target: string; hasCommittedCode: boolean; hasDirtyCode: boolean; digest: string }>;
      assert.equal(chromeCalls.length, 1);
      assert.equal(chromeCalls[0]!.args.includes('--headless=new'), true);
      assert.equal(chromeCalls[0]!.hasCommittedCode, true);
      assert.equal(chromeCalls[0]!.hasDirtyCode, false);
      assert.equal(chromeCalls[0]!.digest, expectedCameraHtmlSha);
      const capturedPngPath = join(captureDir, `${cameraHead}.png`);
      assert.equal(existsSync(capturedPngPath), true);
      const capturedPng = readFileSync(capturedPngPath);
      assert.equal(isPngBytes(capturedPng), true);
      assert.equal(capturedPng.includes(Buffer.from(`screen-sha256\0${expectedCameraHtmlSha}`)), true);
      const calls6 = JSON.parse(readFileSync(logFile, 'utf8')) as Array<{ args: string[] }>;
      const body6 = calls6[6]!.args[calls6[6]!.args.indexOf('--body') + 1]!;
      const expectedCameraLine = `![screen proof](${cameraHead}.png) — ${capturedPng.byteLength} bytes, taken at ${cameraHead.slice(0, 12)} (apps/desktop/src/views/CameraScreen.tsx)`;
      assert.equal(body6.includes(expectedCameraLine), true);

      // Reset working tree to clean main before live URL mismatch check.
      git(repo, ['checkout', '-q', '--', 'apps/desktop/src/views/CameraScreen.tsx']);
      git(repo, ['checkout', '-q', 'main']);

      // Live URL capture refuses when cwd HEAD does not match the PR's commit.
      const r7 = runGhCliWithResult(
        ['pr', 'create', '--title', 'feat(ui): camera-url-mismatch', '--body', 'Mismatch check', '--head', 'feat/camera-screen', '--base', 'main'],
        { cwd: repo, env: { ...baseEnv, ELANOUS_SCREEN_PROOF_DIR: join(root, 'empty-dir'), ELANOUS_SCREEN_PROOF_CHROME: fakeChrome, ELANOUS_SCREEN_PROOF_URL: 'http://127.0.0.1:4173' }, bin: fakeGh },
      );
      assert.equal(r7.ok, true);
      const calls7 = JSON.parse(readFileSync(logFile, 'utf8')) as Array<{ args: string[] }>;
      const body7 = calls7[7]!.args[calls7[7]!.args.indexOf('--body') + 1]!;
      assert.equal(body7.includes('![screen proof'), false);

      // Private-repository delivery: uploads captured PNG to repo proof branch and attaches authenticated blob URL.
      const remoteStateFile = join(root, 'remote-state.json');
      const uploadLogFile = join(root, 'upload-calls.json');
      writeFileSync(remoteStateFile, JSON.stringify({ head: cameraHead, failUpload: false, raceAfterFirstRefRead: false, refReads: 0 }));
      writeFileSync(uploadLogFile, '[]');
      const fakePrivateGh = join(binDir, 'gh-private');
      writeFileSync(
        fakePrivateGh,
        `#!/usr/bin/env bun
import { readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const statePath = ${JSON.stringify(remoteStateFile)};
const state = JSON.parse(readFileSync(statePath, 'utf8'));
if (args[0] === 'api') {
  const methodIdx = args.indexOf('-X');
  const method = methodIdx >= 0 ? args[methodIdx + 1] : 'GET';
  const endpoint = args.find(a => a.startsWith('repos/')) ?? '';
  if (method === 'GET' && endpoint.includes('/git/ref/heads/')) {
    state.refReads += 1;
    const sha = state.raceAfterFirstRefRead && state.refReads >= 2 ? 'e'.repeat(40) : state.head;
    writeFileSync(statePath, JSON.stringify(state));
    process.stdout.write(JSON.stringify({ object: { sha } }));
    process.exit(0);
  }
  if (method === 'GET' && endpoint.includes('/contents/.elanous/screen-proofs/')) {
    process.stderr.write('Not Found');
    process.exit(1);
  }
  if (method === 'PUT' && endpoint.includes('/contents/.elanous/screen-proofs/')) {
    if (state.failUpload) {
      process.stderr.write('HTTP 403 Forbidden');
      process.exit(1);
    }
    const inputIdx = args.indexOf('--input');
    const payload = JSON.parse(readFileSync(args[inputIdx + 1], 'utf8'));
    const uploads = JSON.parse(readFileSync(${JSON.stringify(uploadLogFile)}, 'utf8'));
    uploads.push({ endpoint, branch: payload.branch, contentBase64: payload.content });
    writeFileSync(${JSON.stringify(uploadLogFile)}, JSON.stringify(uploads));
    const htmlUrl = 'https://github.com/' + endpoint.replace(/^repos\\//, '').replace('/contents/', '/blob/' + payload.branch + '/');
    process.stdout.write(JSON.stringify({ content: { html_url: htmlUrl } }));
    process.exit(0);
  }
  process.exit(1);
}
const calls = JSON.parse(readFileSync(${JSON.stringify(logFile)}, 'utf8'));
calls.push({ args });
writeFileSync(${JSON.stringify(logFile)}, JSON.stringify(calls));
process.stdout.write('https://github.com/org/private-repo/pull/' + calls.length + '\\n');
`,
      );
      chmodSync(fakePrivateGh, 0o755);

      const privateEnv: NodeJS.ProcessEnv = {
        ...baseEnv,
        ELANOUS_SCREEN_PROOF_DIR: join(root, 'empty-dir-private'),
        ELANOUS_SCREEN_PROOF_CHROME: fakeChrome,
      };
      const r8 = runGhCliWithResult(
        ['pr', 'create', '-R', 'org/private-repo', '--title', 'feat(ui): private', '--body', 'Private check', '--head', 'feat/camera-screen', '--base', 'main'],
        { cwd: repo, env: privateEnv, bin: fakePrivateGh },
      );
      assert.equal(r8.ok, true);
      const uploads = JSON.parse(readFileSync(uploadLogFile, 'utf8')) as Array<{ endpoint: string; branch: string; contentBase64: string }>;
      assert.equal(uploads.length, 1);
      assert.equal(uploads[0]!.branch, 'elanous/screen-proofs');
      const uploadedPng = Buffer.from(uploads[0]!.contentBase64, 'base64');
      assert.equal(isPngBytes(uploadedPng), true);
      assert.equal(uploadedPng.includes(Buffer.from(`screen-sha256\0${expectedCameraHtmlSha}`)), true);
      const calls8 = JSON.parse(readFileSync(logFile, 'utf8')) as Array<{ args: string[] }>;
      const body8 = calls8[8]!.args[calls8[8]!.args.indexOf('--body') + 1]!;
      const expectedPrivateUrl = `https://github.com/org/private-repo/blob/elanous/screen-proofs/.elanous/screen-proofs/${cameraHead}.png?raw=true`;
      assert.equal(body8.includes(`![screen proof](${expectedPrivateUrl})`), true);

      // Upload failure in a private repository refuses attachment instead of leaking a broken local filename.
      writeFileSync(remoteStateFile, JSON.stringify({ head: cameraHead, failUpload: true, raceAfterFirstRefRead: false, refReads: 0 }));
      const r9 = runGhCliWithResult(
        ['pr', 'create', '-R', 'org/private-repo', '--title', 'feat(ui): private-fail', '--body', 'Upload fail check', '--head', 'feat/camera-screen', '--base', 'main'],
        { cwd: repo, env: privateEnv, bin: fakePrivateGh },
      );
      assert.equal(r9.ok, true);
      const calls9 = JSON.parse(readFileSync(logFile, 'utf8')) as Array<{ args: string[] }>;
      const body9 = calls9[9]!.args[calls9[9]!.args.indexOf('--body') + 1]!;
      assert.equal(body9.includes('![screen proof'), false);

      // Concurrent remote HEAD change during PR creation prevents attaching a screenshot from the wrong commit.
      writeFileSync(remoteStateFile, JSON.stringify({ head: cameraHead, failUpload: false, raceAfterFirstRefRead: true, refReads: 0 }));
      const r10 = runGhCliWithResult(
        ['pr', 'create', '-R', 'org/private-repo', '--title', 'feat(ui): head-race', '--body', 'Race check', '--head', 'feat/camera-screen', '--base', 'main'],
        { cwd: repo, env: privateEnv, bin: fakePrivateGh },
      );
      assert.equal(r10.ok, true);
      const calls10 = JSON.parse(readFileSync(logFile, 'utf8')) as Array<{ args: string[] }>;
      const body10 = calls10[10]!.args[calls10[10]!.args.indexOf('--body') + 1]!;
      assert.equal(body10.includes('![screen proof'), false);
      // A changed head must stop the upload itself, not just remove the later PR-body link.
      assert.equal(JSON.parse(readFileSync(uploadLogFile, 'utf8')).length, 1);

      ctx.recorder.event('connect-pr-screen-proof', { attached: true, realCamera: true, privateDelivery: true, headRaceGuard: true, refusedStale: true, refusedUnread: true });
      return { ok: true };
    },
  },
];
