// HARNESS-CHILD-PROVIDER-BLOCKED (12-04 aws1 · `eln harness orchestrate <12 goals> --concurrency 8`): 10/12 self-implement children
// ran in the universe their harness parent DERIVED (`<tree>/.elanous-test` · ELANOUS_STATE_DIR_SOURCE=derived) and answered
// «openai-codex not configured — LLM PROVIDER BLOCKED» while the installed eln's Codex login (the host owner access mirror
// under its own root) was fine. Expect: a derived child universe reads the host mirror like an explicit test child does ·
// the host's own mirror file counts even when the config names no owner host · a symlinked mirror does not count ·
// the same root stamped WITHOUT «derived» is unchanged · a sim universe never does. Expectations are literals.
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexOwnerMirrorAuthPath, hostOwnerMirrorExists, shouldPreferHostCodexMirror } from './codex-owner-mirror.js';
import { setUserConfigOverlay } from '../user-config/reader.js';

const KEYS = ['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_REMOTE_CODEX_ACCESS_ONLY', 'ELANOUS_TEST_HOME', 'NODE_ENV',
  'ELANOUS_LLM_MODE', 'ELANOUS_SIM_UNIVERSE', 'ELANOUS_UX_SIM_RUN_ID', 'CODEX_HOME', 'ELANOUS_REMOTE_CODEX_MIRROR_PATH'] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const roots: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'codex-derived-')); roots.push(d); return d; };
afterEach(() => {
  setUserConfigOverlay(null);
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const childUniverse = (source: 'derived' | null): string => {
  const universe = join(tmp(), '.elanous-test');
  mkdirSync(universe, { recursive: true });
  process.env.ELANOUS_STATE_DIR = universe;
  if (source) process.env.ELANOUS_STATE_DIR_SOURCE = source; else delete process.env.ELANOUS_STATE_DIR_SOURCE;
  for (const k of ['ELANOUS_REMOTE_CODEX_ACCESS_ONLY', 'ELANOUS_TEST_HOME', 'ELANOUS_LLM_MODE', 'ELANOUS_SIM_UNIVERSE', 'ELANOUS_UX_SIM_RUN_ID']) delete process.env[k];
  process.env.NODE_ENV = 'production';
  return universe;
};

test('the host owner mirror file counts · missing or symlinked does not', () => {
  const host = tmp();
  expect(hostOwnerMirrorExists(host)).toBe(false);
  mkdirSync(join(host, 'remote-parent-credentials', 'cli-mirror'), { recursive: true });
  writeFileSync(join(host, 'remote-parent-credentials', 'cli-mirror', 'auth.json'), '{"version":1,"providers":{}}');
  expect(hostOwnerMirrorExists(host)).toBe(true);
  const linked = tmp();
  mkdirSync(join(linked, 'remote-parent-credentials', 'cli-mirror'), { recursive: true });
  symlinkSync(join(host, 'remote-parent-credentials', 'cli-mirror', 'auth.json'), join(linked, 'remote-parent-credentials', 'cli-mirror', 'auth.json'));
  expect(hostOwnerMirrorExists(linked)).toBe(false);
});

test('a DERIVED child universe on a fleet nonowner prefers the host mirror · the same root stamped without «derived» does not', () => {
  setUserConfigOverlay((c) => ({ ...c, llm: { ...c.llm, codexTokenOwnerHost: 'owner-host-elsewhere' } }));
  childUniverse('derived');
  expect(shouldPreferHostCodexMirror()).toBe(true);
  childUniverse(null);
  expect(shouldPreferHostCodexMirror()).toBe(false);
});

test('a sim universe never prefers the host mirror, derived or not', () => {
  setUserConfigOverlay((c) => ({ ...c, llm: { ...c.llm, codexTokenOwnerHost: 'owner-host-elsewhere' } }));
  childUniverse('derived');
  process.env.ELANOUS_SIM_UNIVERSE = '1';
  expect(shouldPreferHostCodexMirror()).toBe(false);
});

// FLEET-CHILD-ACCESS-ONLY-MIRROR (12-04 minih · fleet capsules: «Codex owner access mirror rejected (reason=missing-file)»,
// 0 tool calls): the host's shell profile exports ELANOUS_REMOTE_CODEX_ACCESS_ONLY=1 and the capsule child gets no explicit
// mirror path — it must read the host mirror, not one inside its isolated universe. An explicit path still wins.
test('an access-only DERIVED child with no explicit path reads the host mirror · an explicit mirror path still wins', () => {
  const universe = childUniverse('derived');
  delete process.env.CODEX_HOME;
  delete process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH;
  process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY = '1';
  expect(shouldPreferHostCodexMirror()).toBe(false);
  // the host root = the (test-pinned) user home's .elanous — never the child's own universe
  const resolved = codexOwnerMirrorAuthPath();
  expect(resolved.endsWith('/.elanous/remote-parent-credentials/cli-mirror/auth.json')).toBe(true);
  expect(resolved.startsWith(universe)).toBe(false);
  const explicit = join(tmp(), 'pod-mirror', 'auth.json');
  process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH = explicit;
  expect(codexOwnerMirrorAuthPath()).toBe(explicit);
});

test('an access-only process that is not a test child keeps its own root', () => {
  const root = join(tmp(), 'state');
  mkdirSync(root, { recursive: true });
  process.env.ELANOUS_STATE_DIR = root;
  for (const k of ['ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_TEST_HOME', 'CODEX_HOME', 'ELANOUS_REMOTE_CODEX_MIRROR_PATH']) delete process.env[k];
  process.env.NODE_ENV = 'production';
  process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY = '1';
  expect(codexOwnerMirrorAuthPath()).toBe(join(root, 'remote-parent-credentials', 'cli-mirror', 'auth.json'));
});
