import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { boothStrings, boothStringShards, parseBoothStringShards } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Synthetic landing facts exercise the real admission path; live pregate is measured separately by HQ.
const PR = 58104;
const REPAIRED_HEAD = '1111111111111111111111111111111111111111';
const OLD_HEAD = '87f8912fe9be8a3abb75bd1fac75a5f8ecada1be';
const PR_FILES = [
  'apps/desktop/src/booth-studio/booth-strings.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-58104-PROOF.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-58104-PROOF.sim.test.ts',
  'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-58104-PROOF.json',
  'src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-58104-PROOF.yaml',
];

function verifyMergedShardsMatchShipped(): { ok: boolean; enCount: number; koCount: number; reason?: string } {
  const merged = parseBoothStringShards({ default_locale: boothStrings.default_locale }, boothStringShards);
  const entries = (table: Readonly<Record<string, string>>, locale: 'en' | 'ko') =>
    Object.entries(table).map(([key, value]) => [locale, key, value] as const).sort();
  const hash = (value: readonly unknown[]) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const en = entries(boothStrings.locales.en, 'en');
  const ko = entries(boothStrings.locales.ko, 'ko');
  const mergedEn = entries(merged.locales.en, 'en');
  const mergedKo = entries(merged.locales.ko, 'ko');
  if (en.length === 0 || en.length !== ko.length) {
    return { ok: false, enCount: en.length, koCount: ko.length, reason: 'locale counts differ or empty' };
  }
  if (hash(en) !== hash(mergedEn) || hash(ko) !== hash(mergedKo)) {
    return { ok: false, enCount: en.length, koCount: ko.length, reason: 'shipped table differs from merged shards' };
  }
  return { ok: true, enCount: en.length, koCount: ko.length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58104-PROOF',
  title: 'PR #58104 shard table integrity proof passes and only a green same-head receipt lands once',
  async run(ctx) {
    const shardCheck = verifyMergedShardsMatchShipped();
    if (!shardCheck.ok) {
      return simWorldFailure('PR #58104 booth-strings shard integrity check failed', JSON.stringify(shardCheck));
    }

    const pr: PrInfo = {
      number: PR, head: REPAIRED_HEAD, base: 'main', draft: false, state: 'OPEN',
      title: 'Repair PR #58104 booth-strings shard integrity proof', author: 'fixture', files: PR_FILES,
    };
    const green: Receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: REPAIRED_HEAD, host: 'fixture',
      focused: [
        'apps/desktop/src/booth-studio/booth-strings.test.ts',
        'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-58104-PROOF.sim.test.ts',
      ],
      focusedExit: 0,
    };
    const attempts: string[] = [];

    async function tick(name: string, receipt: Receipt | null) {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-28T12:50:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === PR && receipt?.head === wanted ? receipt : null,
        olderReceiptHead: () => null,
        focused: row => row.focusedExit === 0 ? { pass: 15, fail: 0 } : { pass: 0, fail: 1 },
        security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: 'merged' }; },
        post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      return {
        error: result.error,
        decision: result.decisions.find(row => row.pr === PR),
        landed: readLedger(stateRoot).find(row => row.pr === PR && row.event === 'landed'),
      };
    }

    const missing = await tick('missing', null);
    const stale = await tick('stale', { ...green, head: OLD_HEAD });
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } });
    const unchecked = await tick('unchecked', { ...green, contractScenes: 'absent' });
    const accepted = await tick('green', green);
    const repeated = await tick('green', green);
    const observed = { shardCheck, missing, stale, conflict, red, unchecked, accepted, repeated, attempts };
    ctx.recorder.event('land.repair.58104.proof', observed);

    if (missing.error || missing.decision?.cls !== 'no-receipt'
      || stale.error || stale.decision?.cls !== 'no-receipt'
      || conflict.error || conflict.decision?.cls !== 'merge-conflict'
      || red.error || red.decision?.cls !== 'pregate-red'
      || unchecked.error || unchecked.decision?.cls !== 'contract-scene-absent'
      || accepted.error || accepted.decision?.action !== 'land' || accepted.landed?.head !== REPAIRED_HEAD
      || repeated.error || repeated.decision !== undefined || attempts.join(',') !== 'green') {
      return simWorldFailure('landing admission differs from the PR #58104 repair contract', JSON.stringify(observed));
    }
    return { ok: true };
  },
}];
