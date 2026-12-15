import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { plainReview } from '../../../../scripts/graph-units/verbs/plain-dir.js';
import { createBodyHandler } from '../../../graph-runner/body-handler.js';
import { loadHeteroBodyContract, parseHandoffReference } from '../../../kit/hetero-body/contract.js';
import type { SimWorldScenario } from '../types.js';

export async function checkBodyReview(root: string) {
  const contract = loadHeteroBodyContract();
  const body = Object.keys(contract.doors).find((name) => contract.doors[name] === 'native');
  assert.ok(body);
  const workdir = join(root, 'draft');
  const artifacts = join(root, 'artifacts');
  const filename = 'brief.md';
  const published = '# Brief\n';
  const ask = 'Check the brief for supporting evidence';
  mkdirSync(workdir);
  const calls: string[] = [];
  const pack = new URL('../../worlds/packs/elan-organ/hetero-body-review.yaml', import.meta.url);
  const { fixture } = parse(readFileSync(pack, 'utf8')) as { fixture: { graphId: string; nodeId: string } };
  const dispatch = createBodyHandler({
    installed: () => true,
    doors: {
      native: async (request) => {
        calls.push(request.body);
        writeFileSync(join(request.workdir, filename), published);
        return { ended: 'ok', text: 'Draft written' };
      },
    },
  });
  const draft = await dispatch({
    graphId: fixture.graphId, runId: 'fixture', nodeId: fixture.nodeId,
    input: { body, ask, context: { workdir, artifacts } }, outputs: {},
  });
  assert.deepEqual(calls, [body]);
  assert.equal(draft.outcome, 'done');
  const receipt = draft.result as Record<string, unknown>;
  assert.equal(receipt.door, 'native');
  const ref = parseHandoffReference(receipt.handoff_ref);
  assert.ok(ref);
  writeFileSync(join(workdir, filename), 'Unpublished edit\n');

  const context = { workdir, artifacts, handoff_in: ref.manifestPath, handoff_ref: ref };
  const review = (reply: string) => plainReview({ input: { context }, outputs: {} }, ask, {
    brain: async (_prompt, cwd) => {
      assert.equal(readFileSync(join(cwd, filename), 'utf8'), published);
      return { ok: true, reply };
    },
  });
  const fix = 'Replace {source} with a citation';
  const fail = await review(JSON.stringify({ verdict: 'fail', 'must-fix': [fix] }));
  assert.equal(fail.outcome, 'fail');
  assert.equal(fail.verdict, 'fail');
  assert.equal(fail.reviewed, true);
  assert.deepEqual(fail['must-fix'], [fix]);

  const pass = await review('Verified. {"verdict":"pass","must-fix":[]}');
  assert.equal(pass.outcome, 'pass');
  assert.equal(pass.reviewed, true);
  const missing = await review('Review interrupted');
  assert.equal(missing.outcome, 'needs-human');
  assert.equal(missing.reviewed, false);
  assert.equal(missing['failure-reason'], 'no verdict line');

  return { body, door: receipt.door, fail, pass, missing };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HETERO-BODY-REVIEW',
  title: 'Live body dispatch produces the expected review verdict',
  async run(ctx) {
    ctx.recorder.event('body.review.verdicts', await checkBodyReview(ctx.universeRoot));
    return { ok: true };
  },
}];
