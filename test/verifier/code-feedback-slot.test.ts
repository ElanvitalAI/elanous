import { afterEach, beforeEach, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { codeFeedbackBuiltin, __resetCodeFeedbackStateForTests, __setTscSpawnerForTests, type TscSpawnChild } from '../../src/verifier/builtins/code-feedback.js';
import { TSC_RADIUS_POLICY_PATH, fileSlotPorts, loadTscRadiusPolicy } from '../../src/kit/tsc-radius/live.js';
import { acquireSlot } from '../../src/kit/tsc-radius/index.js';

const keys = ['ELANOUS_TSC_SLOTS', 'ELANOUS_TSC_SLOT_DIR', 'ELANOUS_TSC_RADIUS_POLICY', 'HARNESS_CODE_FEEDBACK_ENABLED', 'HARNESS_CODE_FEEDBACK_DEBOUNCE_MS', 'HARNESS_CODE_FEEDBACK_TSC_TIMEOUT_MS', 'HARNESS_CODE_FEEDBACK_BG_ENABLED', 'HARNESS_CODE_FEEDBACK_TEST_ENABLED'] as const;
let saved: Record<string, string | undefined>;
let dir: string;
const ctx = { toolId: 'edit', surface: 'skill' } as const;

beforeEach(() => {
  saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  dir = mkdtempSync(join(tmpdir(), 'feedback-slot-'));
  const policy = readFileSync(TSC_RADIUS_POLICY_PATH, 'utf8');
  writeFileSync(join(dir, 'policy.yaml'), policy);
  // The policy names its parts by file name (#43233): they lie beside the copy.
  for (const [, part] of policy.matchAll(/^\w+: ([\w-]+\.yaml)$/gmu)) {
    writeFileSync(join(dir, part!), readFileSync(join(dirname(TSC_RADIUS_POLICY_PATH), part!), 'utf8')
      .replace(/mem_reserve_gb: \d+/, 'mem_reserve_gb: 0.001')
      .replace(/land-full: \d+\s+#/, 'land-full: 0.001 #'));
  }
  delete process.env.ELANOUS_TSC_SLOTS;
  process.env.ELANOUS_TSC_SLOT_DIR = dir;
  process.env.ELANOUS_TSC_RADIUS_POLICY = join(dir, 'policy.yaml');
  process.env.HARNESS_CODE_FEEDBACK_ENABLED = '1';
  process.env.HARNESS_CODE_FEEDBACK_DEBOUNCE_MS = '0';
  process.env.HARNESS_CODE_FEEDBACK_TEST_ENABLED = '0';
  __resetCodeFeedbackStateForTests();
});
afterEach(() => {
  __resetCodeFeedbackStateForTests();
  for (const k of keys) saved[k] === undefined ? delete process.env[k] : process.env[k] = saved[k];
  rmSync(dir, { recursive: true, force: true });
});
const ledger = () => JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as Array<{ owner: string; kind: string }>;

test('detached and killed runs hold the shared full slot until close', async () => {
  process.env.HARNESS_CODE_FEEDBACK_TSC_TIMEOUT_MS = '5';
  process.env.HARNESS_CODE_FEEDBACK_BG_ENABLED = '1';
  const child = new EventEmitter() as EventEmitter & TscSpawnChild;
  child.kill = () => true;
  __setTscSpawnerForTests(() => child);
  const result = await codeFeedbackBuiltin({}, {}, { kind: 'code-feedback' }, ctx);
  expect(result.issues[0]?.code).toBe('code-feedback.tsc-detached');
  expect(ledger()).toMatchObject([{ owner: 'code-feedback', kind: 'land-full' }]);
  child.emit('close', 0, null);
  expect(ledger()).toEqual([]);
});

test('corrupt ledger refuses without spawning and does not report clean', async () => {
  writeFileSync(join(dir, 'ledger.json'), 'broken');
  let spawned = false;
  __setTscSpawnerForTests(() => { spawned = true; throw new Error('unexpected'); });
  const result = await codeFeedbackBuiltin({}, {}, { kind: 'code-feedback' }, ctx);
  expect(spawned).toBe(false);
  expect(result.ok).toBe(false);
  expect(result.issues[0]?.code).toBe('code-feedback.tsc-slot-refused');
});

test('a saturated shared ledger prevents another full-project spawn', async () => {
  const policy = loadTscRadiusPolicy();
  const ports = fileSlotPorts(policy.slots, () => {}, true);
  expect(acquireSlot('land-full', { pid: process.pid, owner: 'other' }, ports, policy.slots, 0).ok).toBe(true);
  const entries = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
  entries[0].gb = 1000000;
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(entries));
  let spawned = false;
  __setTscSpawnerForTests(() => { spawned = true; throw new Error('unexpected'); });
  const result = await codeFeedbackBuiltin({}, {}, { kind: 'code-feedback' }, ctx);
  expect(spawned).toBe(false);
  expect(result.ok).toBe(false);
  expect(result.issues[0]?.message).toContain('no-free-slot');
});

test('synchronous spawn failure releases the acquired slot', async () => {
  __setTscSpawnerForTests(() => { throw new Error('spawn failed'); });
  const result = await codeFeedbackBuiltin({}, {}, { kind: 'code-feedback' }, ctx);
  expect(result.issues[0]?.code).toBe('code-feedback.spawn-error');
  expect(ledger()).toEqual([]);
});
