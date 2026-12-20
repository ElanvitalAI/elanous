import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { parse } from 'yaml';
import { reverseImportAffectedRoots } from '../src/self-implement/pwa-import-graph.js';
import {
  STAGES,
  hostRoom,
  measuredRoom,
  parseStageSlotsPolicy,
  planRemoteLane,
  ratchetOrder,
  type LaneHost,
  type LanePlan,
  type RemoteLanePolicy,
  type Stage,
  type StageCapPolicy,
  type StageSlotsPolicy,
} from '../src/kit/stage-slots/index.js';
import * as policyModule from '../src/kit/stage-slots/policy.js';
import * as remoteLaneModule from '../src/kit/stage-slots/remote-lane.js';

describe('stage-slots index re-export compatibility', () => {
  test('TypeScript checks the public entry point and its existing consumers', () => {
    const repo = resolve(import.meta.dir, '..');
    const entry = new Set(['src/kit/stage-slots/index.ts']);
    const affected = reverseImportAffectedRoots(repo, entry, {}, entry);
    if (!affected.roots) throw new Error(affected.failure);
    expect(affected.typeImporters).toContain('src/kit/review-host-caps/index.ts');
    expect(affected.typeImporters).toContain('test/stage-slots-reexport-compat.test.ts');

    const config = ts.readConfigFile(join(repo, 'tsconfig.gate.json'), ts.sys.readFile);
    const { options, errors } = ts.parseJsonConfigFileContent(config.config, ts.sys, repo, { noEmit: true });
    const host = ts.createCompilerHost(options);
    expect(ts.formatDiagnostics(errors, host)).toBe('');
    const roots = [...affected.roots].map(file => join(repo, file));
    const program = ts.createProgram(roots, options);
    // Check real callers without requesting diagnostics for unrelated transitive dependencies.
    const diagnostics = [...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()];
    for (const file of roots) {
      const source = program.getSourceFile(file);
      if (!source) throw new Error(`Missing consumer: ${file}`);
      diagnostics.push(...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source));
    }
    expect(ts.formatDiagnostics(diagnostics, host)).toBe('');
  }, 60_000);

  test('preserves named value and type re-exports from policy.ts and remote-lane.ts', () => {
    expect(STAGES).toBe(policyModule.STAGES);
    expect(parseStageSlotsPolicy).toBe(policyModule.parseStageSlotsPolicy);
    expect(hostRoom).toBe(remoteLaneModule.hostRoom);
    expect(measuredRoom).toBe(remoteLaneModule.measuredRoom);
    expect(planRemoteLane).toBe(remoteLaneModule.planRemoteLane);
    expect(ratchetOrder).toBe(remoteLaneModule.ratchetOrder);

    const repo = resolve(import.meta.dir, '..');
    const policy: StageSlotsPolicy = parseStageSlotsPolicy(
      parse(readFileSync(join(repo, 'graphs/policies/stage-slots.yaml'), 'utf8')),
    );
    const stage: Stage = 'land';
    const landCap: StageCapPolicy | null = policy.stages[stage];
    expect(landCap).not.toBeNull();
    const remoteLane: RemoteLanePolicy | null = landCap!.remoteLane;
    expect(remoteLane).not.toBeNull();

    const hosts: readonly LaneHost[] = [
      // 출처: #47732 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
      { host: 'alpha', ok: true, why: '', capacity: 4, active: 1, load1: 1, ncpu: 8 },
      // 출처: #47732 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
      { host: 'beta', ok: true, why: '', capacity: 2, active: 0, load1: 0.5, ncpu: 4 },
    ];
    expect(measuredRoom(hosts[0]!, 0.75)).toBe(5);
    expect(hostRoom(hosts[0]!, { slotsPerHost: 2, headroom: 0.75 })).toBe(2);

    const plan: LanePlan = planRemoteLane({
      hosts,
      need: 3,
      prevOpen: [],
      policy: {
        slotsPerHost: 2,
        headroom: 0.75,
        minOpenHosts: remoteLane!.minOpenHosts,
      },
    });
    expect(plan.open.map((o) => o.host)).toEqual(['alpha', 'beta']);
    expect(plan.room).toBe(4);
    expect(ratchetOrder(plan.open, 3)).toEqual(['alpha', 'beta', 'alpha']);
  });
});
