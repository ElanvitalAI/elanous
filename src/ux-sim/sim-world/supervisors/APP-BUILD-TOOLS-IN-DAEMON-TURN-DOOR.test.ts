import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkCoreEdgeProof, sceneImportedTargets } from '../../../kit/principles-lint/core-edge-proof.js';
import { simWorldScenarios } from './APP-BUILD-TOOLS-IN-DAEMON-TURN-DOOR.js';
import type { SimWorldScenarioContext } from '../types.js';

const proof = { kind: 'sim', ref: 'supervisors/APP-BUILD-TOOLS-IN-DAEMON-TURN-DOOR', status: 'new' } as const;
const contract = {
  contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'new' },
  core: [{ id: 'C1', claim: 'The daemon app routes are measured at the shipped entry point', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'The opposite side refuses', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'The real entry point runs in a test universe', proof }],
};

test('cell door accepts the scene covering the daemon entry and shared route merge', () => {
  const result = checkCoreEdgeProof('cell-door', {
    subject: 'cell', id: 'APP-BUILD-TOOLS-IN-DAEMON-TURN', dispatchKind: 'code', contract,
    targetPaths: ['src/boot/daemon-tools/index.ts', 'src/boot/daemon-tools/shared-app-tools.ts'],
  });
  expect(result.error).toBeUndefined();
  const targets = ['src/boot/daemon-tools/index.ts', 'src/boot/daemon-tools/shared-app-tools.ts'];
  expect(sceneImportedTargets(proof, targets)).toEqual(new Set(targets));
  expect(sceneImportedTargets({ ...proof, ref: 'supervisors/APP-BUILD-TOOLS-IN-DAEMON-TURN' }, targets))
    .toEqual(new Set([targets[0]]));
  // Once the device and scene exist, the auto-planned C0 no longer masks missing imports.
  const settled = (ref: string) => {
    const p = { kind: 'sim' as const, ref, status: 'exists' as const };
    return { ...contract, sim: { device: 'supervisors', status: 'exists' },
      core: contract.core.map(row => ({ ...row, proof: p })),
      edges: contract.edges.map(row => ({ ...row, proof: p })),
      universe: contract.universe.map(row => ({ ...row, proof: p })) };
  };
  const judge = (ref: string) => checkCoreEdgeProof('cell-door', {
    subject: 'cell', id: 'APP-BUILD-TOOLS-IN-DAEMON-TURN', dispatchKind: 'code',
    contract: settled(ref), targetPaths: targets,
  });
  expect(judge('supervisors/APP-BUILD-TOOLS-IN-DAEMON-TURN').error)
    .toContain('No sim scene imports src/boot/daemon-tools/shared-app-tools.ts');
  expect(judge(proof.ref).error).toBeUndefined();
});

test('daemon app route scene measures approval and refusal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-build-door-'));
  try {
    const events: unknown[] = [];
    const ctx = { universeRoot: root, seed: 1, recorder: { step: () => {}, event: (kind: string, data: unknown) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    // Four web tools, four readonly exclusions, and two route checks are only a baseline;
    // the scene must also record approval, refusal, and raw evidence.
    const BASELINE_TOOL_AND_ROUTE_CHECKS = 4 + 4 + 2;
    expect(events.length).toBeGreaterThan(BASELINE_TOOL_AND_ROUTE_CHECKS);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
