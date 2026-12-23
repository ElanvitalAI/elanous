import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { deviceIdentity } from '../../../kit/compute-grant/worker-device.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { workerPolicy } from '../../../kit/compute-grant/worker-local.js';
import { simCli } from '../../in-process-cli.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';

const fixture = resolve(import.meta.dir, 'win-member-enroll-crash.ts');
for (const boundary of ['before', 'after']) test(`enrollment killed ${boundary} recording: restart preserves exactly one intent`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'enroll-crash-')), previous = getTestStateRoot();
  setTestStateRoot(root);
  const ledger = join(root, 'world.jsonl'), policy = join(root, 'policy.json');
  const host = `sim-${boundary}-${process.pid}`;
  const identity = deviceIdentity(join(root, 'device'), { available: () => true, protect: b => b, unprotect: b => b });
  const env = { ...process.env, RESOURCE_FACTS_LEDGER: ledger, RESOURCE_FACTS_POLICY: policy };
  writeFileSync(policy, '{}');
  writeFileSync(join(root, 'input.json'), JSON.stringify({ host, publicKey: identity.publicKey }));
  try {
    expect(writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'synthetic crash boundary',
      addTags: [...workerPolicy().enrollment_tags, 'role:review'] }, { ledgerPath: ledger }).result).toBe('applied');
    const child = Bun.spawn([process.execPath, fixture, root, boundary], { env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    try {
      const reader = child.stdout.getReader();
      const marker = await reader.read();
      expect(new TextDecoder().decode(marker.value)).toBe('boundary\n');
      reader.releaseLock();
    } finally {
      child.kill('SIGKILL'); await child.exited; child.stdin.end();
    }
    const count = () => {
      const store = new GrantStore(join(root, 'compute-grant', 'grants.db'));
      try { return store.db.query<{ n: number }, []>('SELECT count(*) n FROM expected_cells').get()!.n; }
      finally { store.close(); }
    };
    expect(count()).toBe(boundary === 'before' ? 0 : 1);
    const restart = await simCli(['grant', 'spot', 'enroll', host], { mode: 'spawn', stateRoot: root,
      env, stdinText: identity.publicKey, detached: false, allowPaths: [['grant', 'spot', 'enroll']] });
    expect(restart.exitCode === 0).toBe(boundary === 'before');
    if (boundary === 'after') expect(restart.stderr.includes('already enrolled')).toBe(true);
    expect(count()).toBe(1);
  } finally { setTestStateRoot(previous ?? null); rmSync(root, { recursive: true, force: true }); }
}, loadGrantPolicy().spot!.ttl);
