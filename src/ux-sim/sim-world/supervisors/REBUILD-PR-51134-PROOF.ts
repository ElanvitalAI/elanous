// PR #51134 rebuild: a recipe-less capability gap becomes one structural recovery.
import { deepStrictEqual, equal } from 'node:assert/strict';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { failures, promoteRepeatFailures } from '../../../kit/failure-inbox/index.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { capabilityGaps, handoffGaps, loadGapPolicy } from '../../../kit/host-readiness/gap-loop.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'REBUILD-PR-51134-PROOF',
  title: 'Recipe-less capability gap becomes one structural recovery while recipe-backed gaps stay observe-only',
  async run({ universeRoot: root, seed }) {
    const config = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      const now = Date.parse('2026-12-27T06:00:00Z') + seed * 60_000;
      const min = opsNumber('failure-inbox.yaml#repeat_structural_min', root);
      const policy = loadGapPolicy(root);

      const makeHost = (host: string, passed: string[]): HostFact => {
        const readiness = {
          at: new Date(now).toISOString(),
          verdict: 'ready' as const,
          kind: 'relay' as const,
          passed,
          failed: [],
          reason: 'Synthetic measurement',
          repoLagH: 0,
        };
        return {
          host,
          roles: ['gate'],
          tags: ['role:gate', 'billing:fixed'],
          paid: true,
          paidApproved: true,
          preemptible: false,
          health: 'healthy',
          hq: false,
          source: 'ledger',
          state: 'active',
          priority: 0,
          ncpu: null,
          note: null,
          readiness,
          capability: healMeasurements(readiness, {}),
        };
      };

      // 1. Boundary: a gap with a matching recipe stays in observe mode (count=1) and never promotes.
      const withRecipeHost = makeHost('recipe-host', ['base', 'gate_runtime', 'gate_mirror', 'pty_spawn']);
      const recipeGaps = capabilityGaps(withRecipeHost, now, policy).filter(g => g.bundle === 'B-PREGATE');
      equal(recipeGaps.length, 1);
      equal(recipeGaps[0]!.recipes.length > 0, true);
      for (let i = 0; i <= min; i++) {
        await handoffGaps(root, withRecipeHost.host, recipeGaps, [], now + i * 60_000);
      }
      const recipeRows = failures(root).filter(r => r.closed === undefined && r.line.includes(withRecipeHost.host));
      equal(recipeRows.length, 1);
      equal(recipeRows[0]!.count, 1);
      equal(recipeRows[0]!.observationRevision, min);

      const cells: { id: string; owner: string; priority: string }[] = [];
      const register = (_: string, cell: { id: string; owner?: string; priority?: string }) => {
        cells.push({ id: cell.id, owner: cell.owner ?? '', priority: cell.priority ?? '' });
      };
      deepStrictEqual(promoteRepeatFailures(root, now + (min + 1) * 60_000, register), []);

      // 2. Core: recipe-less capability gaps across two hosts record occurrences and promote into ONE structural recovery.
      const hostA = makeHost('recipeless-a', ['base', 'gate_runtime', 'gate_mirror', 'pty_spawn']);
      const hostB = makeHost('recipeless-b', ['base', 'gate_runtime', 'gate_mirror', 'pty_spawn']);
      const gapsA = capabilityGaps(hostA, now, { recipes: {} }).filter(g => g.bundle === 'B-PREGATE');
      const gapsB = capabilityGaps(hostB, now, { recipes: {} }).filter(g => g.bundle === 'B-PREGATE');
      equal(gapsA.length, 1);
      equal(gapsA[0]!.recipes.length, 0);
      equal(gapsB[0]!.recipes.length, 0);

      for (let i = 0; i < min - 1; i++) {
        await handoffGaps(root, hostA.host, gapsA, [], now + i * 60_000);
        await handoffGaps(root, hostB.host, gapsB, [], now + i * 60_000);
      }
      deepStrictEqual(promoteRepeatFailures(root, now + min * 60_000, register), []);

      await handoffGaps(root, hostA.host, gapsA, [], now + min * 60_000);
      await handoffGaps(root, hostB.host, gapsB, [], now + min * 60_000);

      const promoted = promoteRepeatFailures(root, now + (min + 1) * 60_000, register);
      equal(promoted.length, 1);
      equal(cells.length, 1);
      equal(cells[0]!.owner, 'RECOVERY');
      equal(cells[0]!.priority, 'P0');

      const openRecipeless = failures(root).filter(r => r.closed === undefined && r.line.includes('recipeless-'));
      equal(openRecipeless.length, 2);
      equal(openRecipeless.every(r => r.structCell === promoted[0] && r.verdict === 'STRUCTURAL'), true);

      // Idempotent re-sweep does not open a second structural recovery.
      deepStrictEqual(promoteRepeatFailures(root, now + (min + 2) * 60_000, register), []);
      equal(cells.length, 1);

      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    } finally {
      if (config === undefined) resetElanousConfigDir();
      else setElanousConfigDir(config, source);
    }
  },
}];
