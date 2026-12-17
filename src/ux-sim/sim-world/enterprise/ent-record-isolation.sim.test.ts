// #46864 review must: the enterprise record scenes write their record in a scene-only directory —
// an ENTERPRISE-SPACE.md already in the universe keeps its exact content after the scene runs.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldDeviceContext, SimWorldScenario } from '../types.js';
import { simWorldScenarios as ledgerUnify } from './ent-ledger-unify.js';
import { simWorldScenarios as kProvision } from '../nexus/ENT-K-PROVISION.js';

const recorder = {
  event() {}, step() {}, seam() {}, onNodeEntry() {}, onProgress() {}, nodeLifecycle() {},
} as unknown as SimWorldDeviceContext['recorder'];

for (const scene of [...ledgerUnify, ...kProvision] as SimWorldScenario[]) {
  test(`${scene.id} keeps an existing ENTERPRISE-SPACE.md in the universe untouched`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'ent-record-isolation-'));
    try {
      const existing = join(universeRoot, 'ENTERPRISE-SPACE.md');
      const original = '# 운영 기록\n- 기업 공간: 예시기획\n- 가입 코드: KEEP-2026\n- 시드 플러그인: keep-me\n## 실습 안내\n보존되어야 하는 기록\n';
      writeFileSync(existing, original);
      const ctx = { world: 'nexus', scenarioId: scene.id, seed: 1, engine: 'mock', universeRoot, recorder } as unknown as SimWorldDeviceContext;
      await (scene as unknown as { run(c: SimWorldDeviceContext): Promise<unknown> }).run(ctx);
      expect(readFileSync(existing, 'utf8')).toBe(original);
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}
