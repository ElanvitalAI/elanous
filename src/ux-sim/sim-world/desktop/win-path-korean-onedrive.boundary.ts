// Dedicated Bun process. Install the OS boundary before loading any product modules.
// No builtin changes survive this child. Only C: is mounted on the fixture directory.
const fs = require('node:fs') as typeof import('node:fs');
const paths = require('node:path') as typeof import('node:path');
import assert from 'node:assert/strict';
const win32 = { ...paths.win32 }, posix = { ...paths.posix };
const [base, fixtures] = process.argv.slice(2);
if (!import.meta.main || !base || !fixtures) throw new Error('expected isolated Windows path fixtures');
const prefix = '\\\\?\\';
const calls: { op: string; path: string; bytes: Buffer }[] = [];
const record = (op: string, path: string) => calls.push({ op, path, bytes: Buffer.from(path) });
function mount(path: string) {
  const drive = path.startsWith(prefix) ? path.slice(prefix.length) : path;
  if (!drive.startsWith('C:\\')) return path;
  const parts = drive.slice(3).split('\\');
  assert(!parts.includes('..') && !drive.includes('/'));
  return posix.join(base, ...parts);
}
const host = { ...fs };
for (const op of ['existsSync', 'mkdirSync', 'mkdtempSync', 'lstatSync', 'statSync', 'readdirSync', 'readFileSync',
  'writeFileSync', 'openSync', 'chmodSync', 'renameSync', 'unlinkSync', 'rmSync', 'realpathSync'] as const) {
  Object.assign(fs, { [op](path: string, ...args: unknown[]) {
    if (typeof path !== 'string' || !/^(?:\\\\\?\\)?C:\\/.test(path)) return Reflect.apply(host[op], host, [path, ...args]);
    record(op, path);
    if (op === 'renameSync') {
      record('renameTo', String(args[0]));
      args[0] = mount(String(args[0]));
    }
    if (op === 'mkdtempSync' && path.length >= 260 && !path.startsWith(prefix)) throw new Error('ENOENT: long mkdtemp');
    const result = Reflect.apply(host[op], host, [mount(path), ...args]);
    if (op === 'mkdtempSync') {
      const created = path + String(result).slice(mount(path).length);
      record('created', created);
      return created;
    }
    if (op === 'realpathSync') {
      assert.equal(result, mount(path));
      return path;
    }
    return result;
  } });
}
for (const op of ['join', 'resolve', 'dirname', 'basename', 'relative', 'isAbsolute'] as const) {
  Object.assign(paths, { [op](...parts: string[]) {
    const api = parts[0]?.startsWith('/') ? posix : win32;
    return Reflect.apply(api[op], api, parts);
  } });
}
Object.assign(paths, { sep: win32.sep });
Object.assign(require('node:child_process'), { spawnSync(command: string) { throw new Error('unexpected system command: ' + command); } });

const { resolveInstance } = require('../../../instance/resolve.js') as typeof import('../../../instance/resolve.js');
const { stateDirSourceForChild } = require('../../../instance/state-dir-source.js') as typeof import('../../../instance/state-dir-source.js');
const { setElanousConfigDir } = require('../../../elanous-config-dir.js') as typeof import('../../../elanous-config-dir.js');
const { createFileBackend, setSecretFileSyncHooksForTest } = require('../../../nexus/config/secrets/file-backend.js') as typeof import('../../../nexus/config/secrets/file-backend.js');
const { installPlugin } = require('../../../plugins/install/plugin-install.js') as typeof import('../../../plugins/install/plugin-install.js');
const { onboardProjectSpace } = require('../../../els/project-space-onboard.js') as typeof import('../../../els/project-space-onboard.js');
Object.defineProperty(process, 'platform', { value: 'win32' });
async function exercise(profile: string, trusted: string) {
  calls.length = 0;
  const env = { ...process.env, NODE_ENV: 'test' as const, ELANOUS_STATE_DIR: profile + '\\.elanous', ELANOUS_STATE_DIR_SOURCE: 'test' };
  const { root } = resolveInstance({ stampedStateDir: env.ELANOUS_STATE_DIR, prodRoot: 'C:\\unused' }, env);
  assert.equal(stateDirSourceForChild(root, { ...env, ELANOUS_STATE_DIR: root.replaceAll('\\', '/') }), 'test');
  setElanousConfigDir(root);
  setSecretFileSyncHooksForTest({ platform: 'win32', dpapi: {
    available: () => true, protect: bytes => bytes.slice().reverse(), unprotect: bytes => bytes.slice().reverse(),
  } });
  await createFileBackend().set('fixture', '경로');
  assert.deepEqual(await createFileBackend().list(), ['fixture']);
  const installed = await installPlugin('turn-demo@fixture', {
    root, marketDir: profile + '\\markets', configPath: profile + '\\config.json', cwd: profile,
    trustedKeys: JSON.parse(trusted), yes: true,
    fetcher: (async () => { throw new Error('offline'); }) as unknown as typeof fetch,
  });
  const asset = win32.join(installed.path, 'docs', '한글 파일.txt');
  assert.deepEqual(fs.readFileSync(asset), Buffer.from('홍길동'));
  const repoPath = profile + '\\demo';
  const git: string[][] = [];
  const create = () => onboardProjectSpace({ repoPath, hands: 1, baseBranch: 'HEAD' }, {
    runGit(cwd, args) {
      assert.equal(cwd, repoPath);
      git.push([...args]);
      if (args[0] === 'worktree') record('argv', args[4]!);
      return { ok: args[0] !== 'show-ref', stdout: args[0] === 'rev-parse' ? cwd : '', stderr: '' };
    },
  });
  const long = profile.length > 260;
  let worktree: string;
  if (long) {
    const message = 'Git repository path is too long. Move the project to a shorter path.';
    assert.throws(create, { message });
    assert.deepEqual(git, []);
    worktree = message;
  } else {
    const result = create();
    assert.deepEqual(result.createdWorktrees, [repoPath + '\\.elanous\\worktrees\\demo-hand-1']);
    assert.deepEqual(git.at(-1), ['worktree', 'add', '-b', 'demo/hand-1', result.createdWorktrees[0], 'HEAD']);
    worktree = git.at(-1)![4]!;
  }
  function observed(op: string, expected: string) {
    const call = calls.find(c => c.op === op && c.path === expected);
    assert.ok(call, 'missing ' + op + ' ' + expected);
    assert.deepEqual(call.bytes, Buffer.from(expected, 'utf8'));
    return call.path;
  }
  const state = observed('mkdirSync', profile + '\\.elanous');
  const vault = observed('renameTo', profile + '\\.elanous\\secrets.json');
  observed('readFileSync', vault);
  observed('existsSync', vault);
  const artifact = observed('readFileSync', (long ? prefix : '') + profile + '\\markets\\fixture\\한글 패키지.tgz');
  const plugin = observed('renameTo', (long ? prefix : '') + profile + '\\.elanous\\plugins\\fixture\\turn-demo\\1.0.0');
  const stage = observed('mkdtempSync', (long ? prefix : '') + profile + '\\.elanous\\plugins\\.staging\\plugin-');
  const write = calls.find(c => c.op === 'writeFileSync' && c.path.endsWith('\\package\\docs\\한글 파일.txt'));
  const created = calls.find(c => c.op === 'created' && c.path.startsWith(stage));
  assert.ok(write && created);
  assert.deepEqual(write.bytes, Buffer.from(created.path + '\\package\\docs\\한글 파일.txt'));
  if (!long) observed('argv', profile + '\\demo\\.elanous\\worktrees\\demo-hand-1');
  return { state, vault, artifact, plugin, worktree, stage, created: created.path, write: write.path, bytes: write.bytes.toString('hex') };
}
const rows = [];
for (const { profile, trusted } of JSON.parse(fixtures)) rows.push(await exercise(profile, trusted));
console.log(JSON.stringify(rows));
