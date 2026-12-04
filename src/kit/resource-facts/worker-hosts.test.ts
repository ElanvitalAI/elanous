// GUARDIAN-SPOT-WORKERS (CEO 12-04 06:39) — a disposable spot host the guardian registers in the world registry is a worker
// like any permanent one: the codex mirror lease and `eln world facts get workers` (rail-catchup) admit it; an unhealthy,
// reserved, HQ or unapproved paid host is never admitted. Fixtures are literal policy rows; no network, no ssh.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseLeaseTarget, CodexLeaseRefusedError } from '../../secret/codex-lease.js';
import { resetResourceFactsCache, resourceFacts } from './facts.js';
import { factGet } from './get.js';
import { workerHosts } from './route.js';
import type { ResourceFacts } from './types.js';

let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'worker-hosts-')); resetResourceFactsCache(); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); resetResourceFactsCache(); });

function facts(): ResourceFacts {
  writeFileSync(join(dir, 'policy.json'), JSON.stringify({
    hosts: {
      'spot-aws-1': { roles: ['gate', 'test'], health: 'healthy', paid: true, paidApproved: true, note: 'guardian-spot 12-04 aws spot' },
      'spot-gcp-1': { roles: ['test'], health: 'healthy', paid: true, paidApproved: true, note: 'guardian-spot 12-04 gcp spot' },
      'spot-gcp-2': { roles: ['gate', 'test'], health: 'unhealthy', paid: true, paidApproved: true, note: 'guardian-spot preempted' },
      'spot-aws-2': { roles: ['gate', 'test'], health: 'healthy', paid: true, paidApproved: false, note: 'guardian-spot not approved' },
      'spot-aws-3': { roles: ['burst'], health: 'healthy', paid: true, paidApproved: true, note: 'guardian-spot burst only' },
      'spot-gcp-3': { roles: ['gate', 'test'], health: 'unknown', paid: true, paidApproved: true, note: 'guardian-spot not yet probed' },
      'hqbox': { roles: ['gate', 'test', 'hand', 'review'], health: 'healthy', hq: true },
    },
  }));
  return resourceFacts({ policyFile: join(dir, 'policy.json'), ledgerPath: join(dir, 'none.jsonl') });
}

test('workerHosts admits a healthy approved spot host with role gate/test, refuses unhealthy · unapproved · non-worker · unknown · HQ', () => {
  const w = workerHosts({ facts: facts() });
  expect(w).toContain('spot-aws-1');
  expect(w).toContain('spot-gcp-1');
  expect(w).not.toContain('spot-gcp-2');
  expect(w).not.toContain('spot-aws-2');
  expect(w).not.toContain('spot-aws-3');
  expect(w).not.toContain('spot-gcp-3');
  expect(w).not.toContain('hqbox');
});

test('eln world facts get workers answers the same list', () => {
  const f = facts();
  const v = factGet(f, 'workers') as string[];
  expect(v).toEqual(workerHosts({ facts: f }));
  expect(v).toContain('spot-aws-1');
  expect(v).not.toContain('hqbox');
});

test('codex mirror lease target: a spot worker is admitted, an unhealthy spot host and the HQ are refused', () => {
  const f = facts();
  const deps = { allowedRoots: () => [dir], allowedHosts: () => workerHosts({ facts: f }), ownerStorePath: () => join(dir, 'owner/auth.json'), ownerHost: () => 'ownerbox' };
  expect(parseLeaseTarget('spot-aws-1', deps, dir)).toEqual({ kind: 'host', host: 'spot-aws-1', remoteDir: '.elanous/remote-parent-credentials/cli-mirror' });
  expect(parseLeaseTarget('SPOT-GCP-1', deps, dir)).toMatchObject({ kind: 'host', host: 'spot-gcp-1' });
  for (const refused of ['spot-gcp-2', 'hqbox', 'spot-aws-2']) {
    let err: unknown = null;
    try { parseLeaseTarget(refused, deps, dir); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(CodexLeaseRefusedError);
    expect((err as CodexLeaseRefusedError).message).toContain('host not a worker in the world registry');
  }
});
