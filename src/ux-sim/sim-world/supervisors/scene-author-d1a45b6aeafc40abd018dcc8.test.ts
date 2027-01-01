import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRepairCellPolicy } from '../../../land-graph/repair-cell.js';
import { runSimKit } from '../../simkit/run.js';
import { asksForScene, contractSceneProof, provedContractScene } from './GOAL-LAND-GATE-REQUIRE-CONTRACT-SCENE-PROOF.js';

const dirs: string[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('SimKit supervisors/GOAL-LAND-GATE-REQUIRE-CONTRACT-SCENE-PROOF is green on both engines', async () => {
  const parent = tmp('sim-contract-scene-');
  const result = await runSimKit({
    ref: 'supervisors/GOAL-LAND-GATE-REQUIRE-CONTRACT-SCENE-PROOF', seeds: [1, 2], engine: 'both', isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null,
  });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['GOAL-LAND-GATE-REQUIRE-CONTRACT-SCENE-PROOF']);
}, 120_000);

test('the shipped repair-cell policy gives contract-scene-absent a claim that asks for the proof scene', async () => {
  const proof = await contractSceneProof(tmp('contract-scene-proof-'));
  expect(proof.landed).toEqual([48401]);
  expect(proof.refused).toEqual({ 48402: 'contract-scene-absent', 48403: 'contract-scene-absent' });
  expect(proof.clause).toBe('contract-scene');
  expect(asksForScene(proof.claims[48402], 48402)).toBe(true);
  expect(provedContractScene(proof)).toBe(true);
}, 60_000);

test('the disabling mutation (contract-scene-absent claim removed from the policy) makes the proof RED', async () => {
  const mutated = () => {
    const p = loadRepairCellPolicy();
    const claims = { ...p.claims };
    delete claims['contract-scene-absent'];
    return { ...p, claims };
  };
  const proof = await contractSceneProof(tmp('contract-scene-mutation-'), mutated);
  expect(proof.claims[48402]).toBe("What #48402 changes works together with main's newer code, and #48402 is no longer refused for contract-scene-absent · proved by running the repaired behaviour, never by a commit or a merge of the branch");
  expect(provedContractScene(proof)).toBe(false);
}, 60_000);
