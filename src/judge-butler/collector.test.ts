// JUDGE-GREEN-ZERO-1209 (collector · contract settlement inputs) — a PR-own scene set cached against an older scene registry is read again (#44562 · #44585 sat
// 14h at «PR diff 에 등록 장면 없음» with `diffScenes: []` cached while their pack rows were registered). Literals (rule 11).
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simSceneIndex } from '../kit/requirement-judge/sim-evidence.js';
import { tickTimeoutMs } from '../kit/tick-clock/index.js';
import { collectPrFacts } from './collector.js';
import { readMetaPr } from '../kit/pr-facts/meta-batch.js';
import { contractSecurityClear, contractUnregisteredScenes } from '../kit/requirement-judge/contract-evidence.js';
import type { GoalContract } from '../kit/goal-contract/index.js';

// Source: the first registry load (simSceneIndex · every world pack) took 4–7s on a loaded msb1/mshq (12-09 20:3x) vs bun's 5s default.
setDefaultTimeout(30_000);

const H = 'cd'.repeat(20);
const SCENE = 'CHILD-HARNESS-BG-SUBAGENT-WAIT';
const diff = 'diff --git a/src/ux-sim/worlds/packs/supervisors/child-harness-bg-subagent-wait.yaml b/src/ux-sim/worlds/packs/supervisors/child-harness-bg-subagent-wait.yaml\n'
  + '+  - id: CHILD-HARNESS-BG-SUBAGENT-WAIT\n+    module: src/ux-sim/sim-world/supervisors/child-harness-bg-subagent-wait.ts\n';

function setup(row: Record<string, unknown>) {
  const cacheDir = mkdtempSync(join(tmpdir(), 'scene-stamp-'));
  writeFileSync(join(cacheDir, 'pr-meta.json'), JSON.stringify({ '44562': { head: H, files: ['x.ts'], title: 't', body: '칸: C', headRef: 'b', ...row } }));
  let reads = 0;
  const deps = {
    merged: new Map([[44562, 'e'.repeat(40)]]), landedHead: () => H, cacheDir,
    prMeta: () => ({ head: H, files: ['x.ts'], title: 't', body: '칸: C', headRef: 'b' }), receipt: () => null, security: () => [],
    ownChange: () => { reads++; return diff; },
  };
  return { deps, cacheDir, reads: () => reads };
}

describe('scene sets cached per scene registry', () => {
  test('the registry holds the scene (precondition)', () => { expect(simSceneIndex().get(SCENE)).toBe('supervisors'); });

  test('a row cached `[]` before the registry stamp → read again · finds the scene · stamps the row · same stamp → kept', () => {
    const s = setup({ diffScenes: [], diffScenesHead: H, diffScenesScoped: true });
    expect(collectPrFacts([44562], s.deps).get(44562)!.diffScenes).toEqual([SCENE]);
    expect(s.reads()).toBe(1);
    const row = readMetaPr(join(s.cacheDir, 'pr-meta.json'), 44562)!;
    expect(row.diffScenesIndex).toMatch(/^\d+:[0-9a-f]+$/);
    const again = setup({ diffScenes: [SCENE], diffScenesHead: H, diffScenesScoped: true, diffScenesIndex: row.diffScenesIndex, diffScenesPolicy: row.diffScenesPolicy });
    expect(collectPrFacts([44562], again.deps).get(44562)!.diffScenes).toEqual([SCENE]);
    expect(again.reads()).toBe(0);
  });

  test('a row cached against another registry → read again', () => {
    const s = setup({ diffScenes: [], diffScenesHead: H, diffScenesScoped: true, diffScenesIndex: '1:deadbeef' });
    expect(collectPrFacts([44562], s.deps).get(44562)!.diffScenes).toEqual([SCENE]);
    expect(s.reads()).toBe(1);
  });
});

describe('contract settlement inputs (JUDGE-GREEN-ZERO-1209)', () => {
  test('post-land window: no finding = security clear · a finding still blocks · no PR = not clear', () => {
    expect(contractSecurityClear([{ securityPostLand: true, securityFindings: [] }])).toBe(true);
    expect(contractSecurityClear([{ securityClear: true, securityFindings: [] }])).toBe(true);
    expect(contractSecurityClear([{ securityPostLand: true, securityFindings: ['secret in log'] }])).toBe(false);
    expect(contractSecurityClear([{ securityFindings: [] }])).toBe(false);
    expect(contractSecurityClear([])).toBe(false);
  });
  test('planned scenes never registered are named · a registered one is not', () => {
    const row = (ref: string) => ({ id: 'C1', claim: 'c', security4: 'none', proof: { kind: 'sim', ref, status: 'new' } });
    const contract = { contract: 'goal-contract@1', core: [row('chaos/UNREGISTERED-CONTRACT-SCENE-FIXTURE'), row(`supervisors/${SCENE}`)], edges: [], universe: [] } as unknown as GoalContract;
    expect(contractUnregisteredScenes(contract)).toEqual(['chaos/UNREGISTERED-CONTRACT-SCENE-FIXTURE']);
  });
});

test('a PR’s reads share the hard deadline and expiry stops later reads in that same PR', () => {
  const s = setup({});
  const seen: string[] = [];
  let now = 0;
  let timeout: number | undefined;
  try {
    const facts = collectPrFacts([44562], {
      ...s.deps,
      budget: { budgetMs: 10, hardBudgetMs: 25, carryMaxMs: 100, clock: () => now },
      receipt: () => {
        seen.push('receipt');
        timeout = tickTimeoutMs(60_000);
        now += 25;
        return null;
      },
      security: () => { seen.push('security'); return []; },
    });
    expect(timeout).toBe(25);
    expect(seen).toEqual(['receipt']);
    expect(facts.has(44562)).toBe(false);
  } finally { rmSync(s.cacheDir, { recursive: true, force: true }); }
});

test('covers reaches the original review only from a merged supplier with a measured own scene', () => {
  const { deps, cacheDir } = setup({});
  try {
    const original = 44561;
    const supplier = 44562;
    const run = (own: string | null) => collectPrFacts([original, supplier], {
      ...deps, cacheDir: undefined, merged: new Map([...deps.merged, [original, 'a'.repeat(40)] as const]),
      landedHead: pr => pr === supplier ? H : 'a'.repeat(40),
      prMeta: pr => ({ ...deps.prMeta(), head: pr === supplier ? H : 'a'.repeat(40),
        body: pr === supplier ? `covers #${original} r1 core ① scene=${SCENE}` : '' }),
      ownChange: () => own,
      contractReview: (pr, head, supplies) => ({ reviewCoreClear: supplies?.some(s => s.target === pr && s.pr === supplier && s.head === H && s.scene === SCENE) ?? false, securityClear: false }),
    }).get(original)?.reviewCoreClear;
    expect(run(diff)).toBe(true);
    expect(run(null)).toBe(false);
    expect(run('')).toBe(false);
    expect(run(diff.replaceAll('src/ux-sim/worlds/packs', 'docs'))).toBe(false);
  } finally { rmSync(cacheDir, { recursive: true, force: true }); }
});
