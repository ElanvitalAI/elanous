import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { runRehearsal } from '../../../land-graph/rtcu-rehearsal-lane.js';
import { replay } from '../desktop/rtcu-real-machine-spike.js';
import type { SimWorldScenario } from '../types.js';

const pass = ['install', 'first-window', 'no-wsl', 'doctor', 'atelier'].map(id => JSON.stringify({
  id, result: 'pass', ms: 1,
  sha256: '9dff50df08c635815f4b19da10f756605a34a79a48d4ba48712782502975a70e',
  ...(id === 'doctor' ? { rc: 0 } : {}),
  ...(id === 'install' ? { install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 1 } } : {}),
}));

export async function proveRehearsal(root: string) {
  const args = replay(root, 136, pass);
  const hosts = args.hosts.map(h => ({ ...h, tags: [...h.tags, 'cloud:azure', 'arch:x86_64', 'lane:rtcu-rehearsal'] }));
  let active = 0, overlap = 0, starts = 0;
  let competing: unknown;
  const input = { ...args, hosts, transport(alias: string, dir: string) {
    const real = args.transport(alias, dir);
    return { ...real, async deploy(steps: Parameters<typeof real.deploy>[0], settings: Parameters<typeof real.deploy>[1]) {
      starts++;
      active++;
      if (active > 1) overlap++;
      // Re-enter the live lane while round one is inside the real scenario runner.
      if (starts === 1) competing = await runRehearsal(input);
      await real.deploy(steps, settings);
    }, async fetch(files: string[]) { await real.fetch(files); active--; } };
  } };
  const out = await runRehearsal(input);
  assert.equal(out.result, 'pass');
  assert.equal(starts, 3); // 출처: cell done criterion — lane runs 3, overlap 0.
  assert.equal(active, 0);
  assert.equal(overlap, 0);
  assert.equal((competing as { result: string }).result, 'blocked');
  const dir = join(root, 'rtcu-rehearsal');
  const run = readdirSync(dir).find(name => name.startsWith('run-'));
  assert(run);
  const saved = JSON.parse(readFileSync(join(dir, run, 'lane.json'), 'utf8'));
  assert.equal(saved.rounds.length, 3);
  assert.equal(new Set(saved.rounds.map((r: { log: string }) => r.log)).size, 3);
  assert(saved.rounds.every((r: { receipt?: { result: string } }) => r.receipt?.result === 'pass'));
  assert(!existsSync(join(root, 'rtcu-rehearsal/rehearsal.lock')));

  // A failed round stops further deployment and retains exclusion until the guest is inspected.
  const failure = replay(root, 137, ['{"id":"install","result":"needs-human","ms":1}']);
  const failed = await runRehearsal({ ...failure, hosts });
  assert.equal(failed.result, 'fail');
  assert.equal('rounds' in failed && Array.isArray(failed.rounds) && failed.rounds.length, 1);
  assert.equal((await runRehearsal(input)).result, 'blocked');
  assert.equal(starts, 3);
  return { runs: starts, overlap, competing: 'blocked', failure: 'retained-lock' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-AZURE-X64-REHEARSAL-LANE-PROOF',
  title: 'Three serial Azure x64 lane rounds with zero overlap and fail-closed handoff',
  async run(ctx) {
    ctx.recorder.event('rtcu.rehearsal', await proveRehearsal(ctx.universeRoot));
    return { ok: true };
  },
}];
