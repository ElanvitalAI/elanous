import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { createRecipeStore, recipeId, recipeKey } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { recordOnboardingSet, type OnboardingTake } from '../../../video-pipeline/onboarding-recording.js';
import type { SimWorldScenario } from '../types.js';

const id = 'COEVO-MOTION-ONBOARDING-SET';
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Record three private tutorials and attach a masked replay failure to its repair',
  async run(ctx) {
    const dir = ctx.universeRoot;
    const runId = [id, ctx.engine, ctx.seed].join('-');
    const root = join(dir, runId);
    const storeDir = join(dir, 'recipes');
    const store = createRecipeStore(storeDir, runId);
    const app = 'Tutorial';
    const machine = { receipts: winStore(dir, () => 'b'.repeat(40)), pr: ctx.seed + 1, head: 'a'.repeat(40), host: runId };
    const topics = ['install', 'signup', 'chat'] as const;
    const takes: OnboardingTake[] = [];
    for (const [n, topic] of topics.entries()) {
      const steps = ['Start', 'Continue'].map(name => ({
        verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name }, expect: { title: topic + name },
      }));
      const body = { goal: topic, target_app: app, key: recipeKey(topic, app), steps, revision: 1, done: { title: 'Ready' } };
      assert(store.save({ ...body, id: recipeId(body) }));
      const frames = ['Start', 'Continue', 'Ready'].map((label, i) => {
        const pixels = new Uint8Array(320 * 180 * 4).fill(100 + n * 40 + i * 10);
        for (let p = 3; p < pixels.length; p += 4) pixels[p] = 255;
        pixels[0] = 251;
        return {
          view: { app, title: i === 2 ? label : topic + label, elements: [
            { layer: 'ax' as const, role: 'button', name: label, box: { x: 0, y: 0, w: 10, h: 10 } }] },
          frame: { app, width: 320, height: 180, pixels,
            regions: [{ kind: 'field' as const, role: 'password', rect: [0, 0, 8, 8] as const }] },
        };
      });
      if (topic === 'signup') takes.push({ topic, frames: [frames[0]!,
        { ...frames[1]!, view: { ...frames[1]!.view, elements: [] } }] });
      takes.push({ topic, frames: n ? frames : [frames[0]!, { secureDesktop: true }, ...frames.slice(1)] });
    }
    const uploads: string[] = [];
    const links = await recordOnboardingSet({ dir, runId, app, machine, storeDir, store, takes }, async (bytes, options, ttl) => {
      assert.equal(options.acl, 'private');
      assert(ttl > 0 && bytes.includes('mdat'));
      const file = join(root, hash(bytes) + '.mp4');
      writeFileSync(file, bytes, { mode: 0o600 });
      uploads.push(hash(bytes));
      return pathToFileURL(file).href;
    });
    assert.deepEqual([...links.keys()], topics);
    assert.equal(new Set(uploads).size, 3);
    assert.deepEqual(store.reactions().map(r => [r.scenario, r.path, r.outcome]), [
      [runId, 'recipe', 'done'], [runId, 'replan', 'failed'], [runId, 'recipe', 'done'], [runId, 'recipe', 'done'],
    ]);
    for (const topic of topics) {
      const proof = JSON.parse(readFileSync(join(root, topic, 'provenance.json'), 'utf8'));
      assert.equal(proof.runId, runId);
      assert.equal(proof.recipeId, store.load(recipeKey(topic, app))!.id);
      assert.equal(proof.sha256, hash(readFileSync(new URL(links.get(topic)!))));
      assert.equal(proof.qc.blackFrames, 0);
      assert(proof.qc.seconds > 0 && proof.qc.mean < 0 && proof.qc.peak < 0);
      assert.equal(proof.shots.filter((s: { status: string }) => s.status === 'needs-human').length, topic === 'install' ? 1 : 0);
      ctx.recorder.event('onboarding.private', { runId, topic, qc: proof.qc });
    }
    const repairs = readFileSync(join(storeDir, 'recipe-repairs.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(repairs.length, 2);
    const replay = repairs[0];
    assert.equal(replay.source, 'replay');
    assert.equal(replay.scenario, runId);
    assert.equal(replay.action, 'review-required');
    assert.equal(replay.reason, 'target missing');
    assert.equal(replay.step, 2);
    assert.equal(replay.recipeId, store.load(recipeKey('signup', app))!.id);
    assert.equal(repairs[0].source, 'replay');
    assert.equal(repairs[0].scenario, runId);
    const repair = repairs[1];
    assert.equal(repair.scenario, 'signup');
    assert.equal(repair.runId, runId);
    assert.equal(repair.recipeId, store.load(recipeKey('signup', app))!.id);
    assert.equal(repair.step, 2);
    const log = join(root, repair.playId + '.json');
    const evidence = JSON.parse(readFileSync(log, 'utf8'));
    const rows = machine.receipts.show(machine.pr);
    assert.equal(rows.length, 1);
    assert(rows[0]?.result === 'fail' && rows[0].logSha256 === hash(readFileSync(log)));
    assert.equal(evidence.runId, runId);
    assert.equal(evidence.reason, 'target missing');
    assert.equal(evidence.sha256, hash(readFileSync(log + '.png')));
    assert.equal((await sharp(log + '.png').raw().toBuffer())[0], 0);
    ctx.recorder.event('onboarding.repair', { runId, step: repair.step, frame: evidence.sha256 });
    return { ok: true };
  },
}];
