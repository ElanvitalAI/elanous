// SMART-MERGE-REMOTE ① scenes (대표 «무거운 일은 모두 수출» · OP 12-10 08:2x KST: HQ load 47–52 — 6 `land repair one` children each ran
// `git worktree add` ⊕ `reset --hard` ⊕ merge in /tmp/git-smart-<pr>-*/wt on mshq at once). Shipped policy.yaml · the real
// placement and the real `inParallel` the repair run uses. No shadow mode.
//   ① 6 repairs · 3 capable room hosts → HQ git 0 · 6 at once on the hosts (2 each)
//   ② no capable host (old eln on every host) → the HQ rule: `parallel` at once, never more
//   ③ the ssh argv runs `land repair one … --here` in the host's checkout under the lane seat (quoted)
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inParallel, parseRepairPolicy, remoteRepairArgv, repairPlacement } from './repair-lane.js';

const POLICY = parseRepairPolicy(readFileSync(join(import.meta.dir, 'policy.yaml'), 'utf8'))!;
const HOSTS = ['msb1', 'minim5', 'spot-aws-1'];

async function tick(capable: readonly string[], n: number) {
  const place = repairPlacement(POLICY, capable);
  const where: string[] = []; let live = 0; let peak = 0;
  await inParallel(Array.from({ length: n }, (_, i) => i), place.parallel, async (i) => {
    live++; peak = Math.max(peak, live);
    where.push(place.host(i) ?? 'hq');
    await new Promise((r) => setTimeout(r, 5));
    live--;
  });
  return { place, where, peak };
}

describe('SMART-MERGE-REMOTE (shipped policy)', () => {
  test('the shipped policy runs repairs remote · 6 at once there · 2 on the HQ', () => {
    expect([POLICY.mergeOn, POLICY.parallelRemote, POLICY.parallel]).toEqual(['remote', 6, 2]);
  });

  test('① 6 repairs · 3 capable hosts → HQ git 0 · 6 at once · 2 per host', async () => {
    const r = await tick(HOSTS, 6);
    console.log(`[repair-remote ①] where ${r.place.where} · peak ${r.peak} · hq ${r.where.filter((w) => w === 'hq').length} · ${HOSTS.map((h) => `${h} ${r.where.filter((w) => w === h).length}`).join(' · ')}`);
    expect(r.place.where).toBe('remote');
    expect(r.where.filter((w) => w === 'hq')).toEqual([]);
    expect(r.peak).toBe(6);
    expect(HOSTS.map((h) => r.where.filter((w) => w === h).length)).toEqual([2, 2, 2]);
  });

  test('② no capable host → the HQ rule (parallel at once)', async () => {
    const r = await tick([], 6);
    expect([r.place.where, r.peak, r.where.every((w) => w === 'hq')]).toEqual(['hq', 2, true]);
    expect(repairPlacement({ ...POLICY, mergeOn: 'hq' }, HOSTS).where).toBe('hq');
  });

  test('③ ssh argv: the host checkout · the lane seat · `--here` · quoted', () => {
    const argv = remoteRepairArgv('msb1', 'source/elanous-agent', 'TRAIN-MANAGER', ['land', 'repair', 'one', '44010', '--branch', "it's", '--here'], 10);
    expect(argv.slice(0, 6)).toEqual(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', 'msb1']);
    expect(argv[6]).toBe(`zsh -lc 'cd '\\''source/elanous-agent'\\'' && ELANOUS_TRACK='\\''TRAIN-MANAGER'\\'' elanous '\\''land'\\'' '\\''repair'\\'' '\\''one'\\'' '\\''44010'\\'' '\\''--branch'\\'' '\\''it'\\''\\'\\'''\\''s'\\'' '\\''--here'\\'''`);
  });
});
