// TESTS-NEVER-CALL-GITHUB (12-22) — a test world with a fake gh still reached the real one on Linux workers. Each run listed every open PR
// again from an empty state folder (100 to 200 calls), and the hourly quota that reviews and landings share ran dry.
// Two doors are closed here, and a call through either one makes the running test red:
//   · gh: its config names a local socket, so every request goes there whatever token the test or the machine holds.
//   · fetch: api.github.com is refused. A test that replaces globalThis.fetch is not touched.
// Not covered: git over the network, curl, fetch inside a child process, and a test that hands gh its own GH_CONFIG_DIR.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BIRTH_ENV } from './birth-env.js';
import { removeAtEnd } from './remove-at-end.js';
import { removeDeadRunLeftovers } from './dead-run-leftovers.js';

// A run that was killed left its folder and its socket: this run takes away those whose process is gone (dead-run-leftovers.ts).
const LEFT_AFTER_MS = 6 * 3_600_000; // not-policy: longer than any test run, so a live run that another container started is never touched
removeDeadRunLeftovers(tmpdir(), /^elanous-test-gh-(\d+)$/u, { olderThanMs: LEFT_AFTER_MS });
if (process.platform !== 'win32') removeDeadRunLeftovers('/tmp', /^eln-test-gh-(\d+)\.sock$/u, { olderThanMs: LEFT_AFTER_MS });
const dir = join(tmpdir(), `elanous-test-gh-${process.pid}`), log = join(dir, 'calls.log');
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
// A socket path holds about 100 characters, so it does not live under a deep TMPDIR.
const socket = process.platform === 'win32' ? join(dir, 'absent.sock') : `/tmp/eln-test-gh-${process.pid}.sock`;
writeFileSync(join(dir, 'config.yml'), `version: 1\nhttp_unix_socket: ${JSON.stringify(socket)}\n`);
writeFileSync(join(dir, 'hosts.yml'), 'github.com:\n    oauth_token: a-test-has-no-login\n    user: test\n');

/** What every child of a test gets, also one started without an `env`. */
export const GITHUB_BLOCK_ENV: Readonly<Record<string, string | undefined>> = {
  GH_CONFIG_DIR: dir, GH_TOKEN: undefined, GITHUB_TOKEN: undefined, GH_ENTERPRISE_TOKEN: undefined, GITHUB_ENTERPRISE_TOKEN: undefined, GH_HOST: undefined,
  // ELS-TEST-HOLDER-CLEANUP: an els server or pane holder that a test leaves behind ends itself when this process is gone.
  ELS_TEST_OWNER_PID: String(process.pid),
};
/** The env this process was born with (Bun's own default for children), with GitHub blocked. */
export const BLOCKED_BIRTH_ENV: Readonly<Record<string, string | undefined>> = { ...BIRTH_ENV, ...GITHUB_BLOCK_ENV };
/** An env the test wrote itself: only the folder is added, so its made-up tokens stay. A test that names its own GH_CONFIG_DIR keeps it. */
export const blockOwnEnv = (env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> =>
  ({ ...env, GH_CONFIG_DIR: env.GH_CONFIG_DIR ?? dir, ELS_TEST_OWNER_PID: env.ELS_TEST_OWNER_PID ?? String(process.pid) });
for (const [key, value] of Object.entries(GITHUB_BLOCK_ENV)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }

const shared = new SharedArrayBuffer(8), hits = new Int32Array(shared);
if (process.platform !== 'win32') {
  rmSync(socket, { force: true });
  const server = new Worker(new URL('./github-block-server.ts', import.meta.url).href);
  server.postMessage({ socket, hits: shared, log });
  (server as unknown as { unref(): void }).unref();
  Atomics.wait(hits, 1, 0, 5_000);
}
removeAtEnd(socket, dir);

const realFetch = globalThis.fetch;
globalThis.fetch = Object.assign((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!['api.github.com', 'uploads.github.com'].includes(URL.parse(url)?.hostname ?? '')) return realFetch(input, init);
  writeFileSync(log, `fetch ${url}\n`, { flag: 'a' }); Atomics.add(hits, 0, 1);
  return Promise.reject(new Error(`a test called GitHub (test/github-block.ts): ${url}`));
}, realFetch);

/** The calls since the last look, or null. */
export function takeGithubCalls(): string | null {
  const n = Atomics.exchange(hits, 0, 0);
  if (!n) return null;
  const seen = existsSync(log) ? readFileSync(log, 'utf8').trim() : '';
  rmSync(log, { force: true });
  return `${n} call(s) to the real GitHub: ${seen.split('\n').slice(0, 5).join(' · ')}`;
}
