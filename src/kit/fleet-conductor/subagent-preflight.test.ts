import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fleetBatchScript, type RemoteFleetBatch } from './remote-fleet-batch.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
/** A synthetic host: its own home and an `eln` that answers the relay question and records what else was started. */
function host(relayOk: boolean) {
  const home = mkdtempSync(join(tmpdir(), 'preflight-')); roots.push(home);
  const bin = join(home, '.bun', 'bin'); mkdirSync(bin, { recursive: true }); mkdirSync(join(home, 'work'));
  writeFileSync(join(bin, 'eln'), `#!/bin/bash\nif [ "$*" = "brain relay status" ]; then echo asked >> "$HOME/asked"; ${relayOk ? 'exit 0' : 'echo "HTTP 401" >&2; exit 1'}; fi\necho '{}'\n`);
  chmodSync(join(bin, 'eln'), 0o755);
  const run = (kind: RemoteFleetBatch['kind'], env: Record<string, string>) => spawnSync('bash', ['-s'], { encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH ?? '' },
    input: fleetBatchScript({ universe: { stamp: { kind: 'prod', headSha: 'a'.repeat(40) } } as RemoteFleetBatch['universe'], workDir: '~/work', runId: 'r', kind },
      {} as Parameters<typeof fleetBatchScript>[1], 'true', env) });
  return { run, asked: () => existsSync(join(home, 'asked')), started: () => existsSync(join(home, 'work', 'batch.pid')) };
}
const RELAY = { ELANOUS_BRAIN_RELAY_URL: 'http://relay.invalid', ELANOUS_LLM_MODEL: 'hq:synthetic' };

test('a subagent batch does not start on a host whose relay brain refuses it, and names why', () => {
  const h = host(false), r = h.run('subagent', RELAY);
  expect(r.status).toBe(1);
  expect(r.stderr).toBe('capsule preflight: HQ relay brain is not usable on this host: HTTP 401\n');
  expect(h.started()).toBe(false);
});
test('a relay model without a relay address is still asked, so it cannot fall to another subscription', () => {
  const h = host(false);
  expect(h.run('subagent', { ELANOUS_LLM_MODEL: 'hq:synthetic' }).status).toBe(1);
  expect(h.started()).toBe(false);
});
test('a host whose relay answers starts the batch', () => {
  const h = host(true);
  expect(h.run('subagent', RELAY).status).toBe(0);
  expect([h.asked(), h.started()]).toEqual([true, true]);
});
test('a body on its own login is not asked; a child harness told to use the relay is, like a subagent', () => {
  const own = host(false), child = host(false);
  expect([own.run('subagent', {}).status, child.run('child-harness', RELAY).status]).toEqual([0, 1]);
  expect([own.asked(), child.asked(), own.started(), child.started()]).toEqual([false, true, true, false]);
});
