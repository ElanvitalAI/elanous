// HETERO-M2-BODY-ADAPTER-4-1 — Baseline establishes whether body-adapter coverage already exists.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createBodyHandler } from '../../../graph-runner/body-handler.js';
import {
  doorFor,
  loadHeteroBodyContract,
  parseHandoffReference,
  verifyHandoffManifest,
  workGraphFor,
} from '../../../kit/hetero-body/contract.js';
import type { SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HETERO-BODY-BASELINE',
    title: 'Baseline establishes whether body-adapter coverage already exists',
    async run(ctx) {
      const adapterExpectPath = join(ROOT, 'src/ux-sim/worlds/expect/worker/hetero-body-adapter.json');
      assert.equal(existsSync(adapterExpectPath), true);
      const adapterExpect = JSON.parse(readFileSync(adapterExpectPath, 'utf8')) as {
        entries?: Record<string, { expect?: string }>;
      };
      assert.equal(adapterExpect.entries?.['worker/HETERO-M2-BODY-ADAPTER-4']?.expect, 'green');

      const contract = loadHeteroBodyContract();
      const bodies = Object.keys(contract.doors);
      assert.ok(bodies.length > 0);
      for (const body of bodies) {
        assert.equal('refused' in doorFor(contract, body), false);
      }
      assert.equal('refused' in doorFor(contract, 'unknown-body'), true);
      assert.equal(workGraphFor(contract, { deliverable: 'document' }).kind, 'work-graph');
      assert.equal(workGraphFor(contract, { deliverable: 'code' }).kind, 'code');

      const nativeBody = bodies.find((name) => contract.doors[name] === 'native');
      assert.ok(nativeBody);
      const draftNode = 'baseline-draft';
      const workdir = join(ctx.universeRoot, draftNode);
      const artifacts = join(ctx.universeRoot, 'baseline-artifacts');
      mkdirSync(workdir, { recursive: true });
      const handler = createBodyHandler({
        installed: () => true,
        doors: {
          native: async (req) => {
            writeFileSync(join(req.workdir, 'note.md'), '# baseline note\n');
            return { ended: 'ok', text: 'wrote baseline note' };
          },
        },
      });
      const out = await handler({
        graphId: ctx.scenarioId,
        runId: 'baseline-run',
        nodeId: draftNode,
        input: { body: nativeBody, ask: 'Write a baseline note', context: { workdir, artifacts } },
        outputs: {},
      });
      assert.equal(out.outcome, 'done');
      const ref = parseHandoffReference((out.result as Record<string, unknown> | undefined)?.handoff_ref);
      assert.ok(ref);
      const verified = verifyHandoffManifest(contract, artifacts, ref.manifestPath, ref.manifestSha256);
      assert.equal(verified.ok, true);

      ctx.recorder.event('hetero-body.baseline', {
        bodies: bodies.length,
        adapterExpect: 'green',
        handoffOk: verified.ok,
      });
      return { ok: true };
    },
  },
];
