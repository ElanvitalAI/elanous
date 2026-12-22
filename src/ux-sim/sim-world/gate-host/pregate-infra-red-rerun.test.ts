import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { simCli } from '../../in-process-cli.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';

test('same-head resubmission requeues an outputless RED and avoids its previous host', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-'));
  try {
    const kinds = parseJobKinds(readFileSync('graphs/policies/job-kinds.yaml', 'utf8'));
    const store = fileDeskStore(dir, () => 0);
    const host = DEFAULT_HOSTS[0]!.host;
    const input = { kind: 'pregate-light', by: 'OP', params: { pr: '1', head: 'a'.repeat(40) } };
    const initial = submit(store, kinds, input, 0).job;
    store.write({ ...initial, status: 'done', host, endedAt: new Date(0).toISOString(), result: { rc: 1, outTail: '' } });
    const result = submit(store, kinds, input, 0);
    expect(result.reused).toBe(false);
    expect(result.requeued).toBe(true);
    expect(result.reason).toBe('outputless-red');
    expect(readFileSync(join(dir, 'events.jsonl'), 'utf8')).toContain('"reason":"outputless-red"');
    expect(result.job.status).toBe('queued');
    expect(result.job.attempt).toBe(initial.attempt + 1);
    expect(result.job.params.avoid_hosts?.split(',')).toContain(host);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a measured RED is reused until the policy retry window expires', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-'));
  try {
    const kinds = parseJobKinds(readFileSync('graphs/policies/job-kinds.yaml', 'utf8'));
    const store = fileDeskStore(dir, () => 0);
    const input = { kind: 'pregate-light', by: 'OP', params: { pr: '1', head: 'a'.repeat(40) } };
    const initial = submit(store, kinds, input, 0).job;
    store.write({ ...initial, status: 'done', host: DEFAULT_HOSTS[0]!.host, endedAt: new Date(0).toISOString(), result: { rc: 1, outTail: 'changed-tsc failed' } });
    const retry = kinds.kinds.get(input.kind)!.retryAfterMin * 60_000;
    expect(submit(store, kinds, input, retry - 1)).toMatchObject({ reused: true, requeued: false, job: { status: 'done', attempt: initial.attempt } });
    expect(submit(store, kinds, input, retry)).toMatchObject({ reused: false, requeued: true, job: { status: 'queued', attempt: initial.attempt } });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a held host RED with output is requeued with the latest explicit avoidance and the failed host', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-'));
  try {
    const kinds = parseJobKinds(readFileSync('graphs/policies/job-kinds.yaml', 'utf8'));
    const store = fileDeskStore(dir, () => 0);
    const [host, oldHost, requestedHost] = DEFAULT_HOSTS.slice(0, 3).map((h) => h.host);
    const input = { kind: 'pregate-light', by: 'OP', params: { pr: '1', head: 'a'.repeat(40), avoid_hosts: oldHost! } };
    const initial = submit(store, kinds, input, 0).job;
    store.write({ ...initial, status: 'done', host, endedAt: new Date(0).toISOString(), result: { rc: 1, outTail: 'failed' } });
    writeFileSync(join(dir, 'runner-loss-holds.json'), JSON.stringify({ [host!]: { losses: [], holdUntil: kinds.desk.runnerLossWindowMin! * 60_000 } }));
    const result = submit(store, kinds, { ...input, params: { ...input.params, avoid_hosts: requestedHost! } }, 0);
    expect(result).toMatchObject({ reused: false, requeued: true, reason: 'host-held-red', job: { status: 'queued', attempt: initial.attempt + 1 } });
    expect(result.job.params.avoid_hosts?.split(',')).toEqual([requestedHost, host]);
    expect(result.job.params.avoid_log).toBe(host!);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('gate-host scenes run in an isolated test universe for three seeds', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      for (const id of ['PREGATE-INFRA-RED-RERUN', 'PREGATE-REAL-RED-REUSED', 'PREGATE-INFRA-RED-EVENT']) {
        const result = await simCli(['--config-dir', dir, 'sim', 'world', 'run', 'gate-host', '--only', id, '--seed', String(seed), '--run-id', `${id}-${seed}`],
          { mode: 'spawn', stateRoot: dir, configRoot: dir, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60_000 });
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain(id);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 180_000);
