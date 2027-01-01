import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hasOperatingUndoRecord } from '../../../kit/undo-records/operating.js';
import { openTriggerRegistry, retireTrigger, reviveTrigger } from '../../../loops/trigger-registry.js';
import { isolatedOperatingUndo } from '../../../kit/grid/isolated-operating-rehearsal.js';
import { plainWork } from '../fleet/grid-work-envelope.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { createHash } from 'node:crypto';
import { captainHere } from '../../../kit/grid/captain-live.js';
import { defaultStepDoorExecutor, rehearseChunkOperatingSteps, rehearseOperatingStep, refuseStepBeforeStart } from '../../../kit/grid/ops-step.js';

const first: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-59005-PROOF',
  title: 'The real captain rehearses a trigger on an isolated registry before operating',
  async run(ctx) {
    try {
      const repo = join(ctx.universeRoot, 'repo'); mkdirSync(repo, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
      git('init', '-q'); writeFileSync(join(repo, 'base'), 'base'); git('add', 'base'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
      const dir = join(ctx.universeRoot, 'chunk'); mkdirSync(dir);
      const graphId = 'synthetic-retired-trigger';
      const db = openTriggerRegistry(dir);
      try {
        db.run(`INSERT INTO graph_trigger_registry (graph_id, decl_json, decl_sha, stage, registered_at, updated_at) VALUES (?, ?, 'synthetic', 'retired', '2026-01-01', '2026-01-01')`, [graphId, JSON.stringify({ graphId, file: 'synthetic.yaml' })]);
        const step = plainWork({ kind: 'trigger', do: 'Revive trigger', verb: 'execute', gives: 'ops-action', done: [{ id: 'D1', text: 'trigger revived' }], inputs: [], write: [], result: 'trigger', never: ['No irreversible action'], ask: 'Revive trigger', step: { door: 'verb-execute', action: 'trigger.revive', params: { graphId }, undo: 'Retire trigger', undoTried: true } });
        const liveGraphId = `${graphId}-live`;
        db.run(`INSERT INTO graph_trigger_registry (graph_id, decl_json, decl_sha, stage, registered_at, updated_at) VALUES (?, ?, 'synthetic', 'live', '2026-01-01', '2026-01-01')`, [liveGraphId, JSON.stringify({ graphId: liveGraphId, file: 'synthetic.yaml' })]);
        const retire = plainWork({ ...step, do: 'Retire trigger', ask: 'Retire trigger', step: { door: 'verb-execute', action: 'trigger.retire', params: { graphId: liveGraphId }, undo: { action: 'trigger.revive', params: { graphId: liveGraphId } }, undoTried: true } });
        writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b', captain: 'c', base, places: 1, tries: 1, envelopes: [step, retire] }));
        writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b', captain: 'c', until: Date.now() + 180000 }));
        assert.equal(hasOperatingUndoRecord(dir, { ...step.step!, undo: step.step!.undo! }), false);
        // Reproduce #59005's old call exactly: no executor means no record, and admission refuses it.
        assert.deepEqual(await rehearseOperatingStep(dir, step, { scene: 'old-captain' }), { ok: false, reason: 'an isolated rehearsal executor is required' });
        await rehearseChunkOperatingSteps(dir, [step, retire]);
        assert.equal(refuseStepBeforeStart(step, undefined, dir), 'refused before it starts: no sealed sim record proves this step and undo restored state');
        assert.equal(refuseStepBeforeStart(retire, undefined, dir), 'refused before it starts: no sealed sim record proves this step and undo restored state');
        // Unrelated admission rules remain unchanged, independently of any record.
        assert.equal(refuseStepBeforeStart({ ...step, step: { ...step.step!, door: 'raw-shell' } }), 'refused before it starts: door raw-shell is not an allowed door');
        assert.equal(refuseStepBeforeStart({ ...step, step: { ...step.step!, undo: '' } }), 'refused before it starts: step must say before it starts how it is undone');
        assert.equal(refuseStepBeforeStart({ ...step, step: { ...step.step!, undoTried: false } }), 'refused before it starts: step undo was not tried in the sim world');
        assert.equal(refuseStepBeforeStart({ ...step, step: { ...step.step!, action: 'billing.charge' } }), 'refused before it starts: step spends money');
        assert.equal(refuseStepBeforeStart({ ...step, step: { ...step.step!, action: 'customer.send' } }), 'refused before it starts: step sends to a customer');
        assert.equal(refuseStepBeforeStart({ ...step, step: { ...step.step!, action: 'permission.grant' } }), 'refused before it starts: step touches a permission');
        assert.equal(refuseStepBeforeStart({ ...step, step: { ...step.step!, action: 'record.delete_permanently' } }), 'refused before it starts: step deletes for good');
        assert.equal(refuseStepBeforeStart(step), null);
        // The external CLI is the fake device: it calls the real registry transition in this universe.
        // SimKit deliberately blocks the production CLI while its fake brain is enabled.
        const ports = { keep: true as const, now: Date.now, see: async () => new Map(), batch: async () => [], executeStep: defaultStepDoorExecutor({ stateRoot: dir, executors: { 'trigger.revive': async ({ params }) => ({ ok: true, result: { executed: true, ...reviveTrigger(db, String(params.graphId)) } }), 'trigger.retire': async ({ params }) => ({ ok: true, result: { executed: true, ...retireTrigger(db, String(params.graphId)) } }) } }) };
        const end = await captainHere(dir, repo, ports);
        assert.equal(end.done, 2, JSON.stringify(end));
        assert.equal(hasOperatingUndoRecord(dir, { ...step.step!, undo: step.step!.undo! }), true);
        assert.equal(hasOperatingUndoRecord(dir, { ...retire.step!, undo: retire.step!.undo! }), true);
        assert.deepEqual(db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(liveGraphId), { stage: 'retired' });
        assert.deepEqual(db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(graphId), { stage: 'live' }, `end=${JSON.stringify(end)} receipts=${readFileSync(join(dir, 'receipts.jsonl'), 'utf8')}`);
        const records = readFileSync(join(dir, 'undo-records', 'records.jsonl'), 'utf8');
        assert.equal(records.trim().split('\n').length, 2);
        const again = await captainHere(dir, repo, ports);
        assert.equal(again.done, 2);
        assert.equal(readFileSync(join(dir, 'undo-records', 'records.jsonl'), 'utf8'), records);
        assert.deepEqual(db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(graphId), { stage: 'live' });
        const other = { ...step.step!, undo: { action: 'trigger.retire', params: { graphId: `${graphId}-other` } } };
        assert.equal(hasOperatingUndoRecord(dir, other), false);
        assert.equal(hasOperatingUndoRecord(dir, { ...step.step!, undo: 'Revive trigger' }), false);
        assert.equal((await isolatedOperatingUndo(dir)(other, step, { ok: false })).ok, false);
        assert.deepEqual(db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(graphId), { stage: 'live' });
        ctx.recorder.event('captain.default_rehearsal', { done: 2, stage: 'live', sealed: 2 });
        return { ok: true as const };
      } finally { db.close(); }
    } catch (error) {
      const detail = String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 800);
      return simWorldFailure(`default rehearsal failed: ${detail}`, detail);
    }
  },
}];

const second: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-59005-PROOF',
  title: 'An isolated rehearsal port reaches the captain without supplying records',
  async run(ctx) {
    try {
      const repo = join(ctx.universeRoot, 'repo'); mkdirSync(repo, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
      git('init', '-q'); writeFileSync(join(repo, 'base'), 'base'); git('add', 'base'); git('commit', '-qm', 'base');
      const base = git('rev-parse', 'HEAD');
      const step = plainWork({ kind: 'config', do: 'Change switch', ask: 'Change switch', verb: 'execute', gives: 'ops-action', done: [{ id: 'D1', text: 'switch changed' }], inputs: [], write: [], result: 'step', never: ['Never omit undo'], step: { door: 'verb-execute', action: 'config.set', params: { key: 'k' }, undo: { action: 'config.restore', params: { key: 'k' } }, undoTried: true } });
      const calls: string[] = [];
      async function run(name: string, succeed: boolean) {
        const dir = join(ctx.universeRoot, name); mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: name, captain: 'c', base, places: 1, tries: 1, envelopes: [step] }));
        writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: name, captain: 'c', until: 1900000000000 }));
        const end = await captainHere(dir, repo, {
          now: () => 1800000000000, see: async () => new Map(), batch: async () => [],
          rehearsal: { executeStep: async s => { calls.push(`${name}:rehearsal:${s.action}`); return { ok: succeed, ...(succeed ? {} : { error: 'unavailable' }) }; } },
          executeStep: async s => { calls.push(`${name}:live:${s.action}`); return { ok: true }; },
        });
        return { dir, end };
      }
      // The reported pre-fix call omitted an executor. Reproduce that exact failure mode
      // explicitly, so the negative control remains meaningful once the captain is repaired.
      const normal = join(ctx.universeRoot, 'missing-executor'); mkdirSync(normal, { recursive: true });
      const graphId = `synthetic-${createHash('sha256').update(ctx.universeRoot).digest('hex').slice(0, 12)}`;
      const normalStep = plainWork({ kind: 'trigger', do: 'Revive trigger', ask: 'Revive trigger', verb: 'execute', gives: 'ops-action', done: [{ id: 'D1', text: 'trigger revived' }], inputs: [], write: [], result: 'step', never: ['Never omit undo'], step: { door: 'verb-execute', action: 'trigger.revive', params: { graphId }, undo: { action: 'trigger.retire', params: { graphId } }, undoTried: true } });
      const missing = await rehearseOperatingStep(normal, normalStep, { scene: 'missing-executor' });
      assert.deepEqual(missing, { ok: false, reason: 'an isolated rehearsal executor is required' }, 'executor-free rehearsal reports the missing executor');
      await rehearseChunkOperatingSteps(normal, [normalStep]);
      assert.match(refuseStepBeforeStart(normalStep, undefined, normal, true)!, /no sealed sim record proves this step and undo restored state/, 'executor-free rehearsal reproduces the reported admission refusal');
      // Inputs outside the missing-executor failure retain their prior admission decisions
      // through the normal entry, without an injected executor or a supplied record.
      async function rejected(name: string, candidate: typeof normalStep) {
        const dir = join(ctx.universeRoot, name); mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: name, captain: 'c', base, places: 1, tries: 1, envelopes: [candidate] }));
        writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: name, captain: 'c', until: Date.now() + 600_000 }));
        return captainHere(dir, repo);
      }
      const wrongDoor = await rejected('wrong-door', { ...normalStep, step: { ...normalStep.step!, door: 'not-a-door' } });
      assert.equal(wrongDoor.done, 0, 'an unapproved door is not executed');
      assert.equal(wrongDoor.left[0]?.why, 'refused before it starts: door not-a-door is not an allowed door', 'an unapproved door keeps its refusal');
      const noUndo = await rejected('no-undo', { ...normalStep, step: { ...normalStep.step!, undo: undefined } });
      assert.equal(noUndo.done, 0, 'a step without undo is not executed');
      assert.equal(noUndo.left[0]?.why, 'refused before it starts: step must say before it starts how it is undone', 'a step without undo keeps its refusal');
      const good = await run('good', true);
      assert.equal(good.end.done, 1, 'isolated rehearsal permits the step');
      assert.deepEqual(calls, ['good:rehearsal:config.restore', 'good:live:config.set'], 'rehearsal precedes live execution');
      assert.equal(refuseStepBeforeStart(step, undefined, good.dir, true), null, 'producer leaves a valid sealed record');
      const ledger = join(good.dir, 'undo-records', 'records.jsonl');
      const row = JSON.parse(readFileSync(ledger, 'utf8')); row.action = 'different'; writeFileSync(ledger, `${JSON.stringify(row)}\n`);
      assert.match(refuseStepBeforeStart(step, undefined, good.dir, true)!, /no sealed sim record/, 'tampering is refused');
      const bad = await run('bad', false);
      assert.equal(bad.end.done, 0, 'failed rehearsal does not run the live step');
      assert.deepEqual(calls, ['good:rehearsal:config.restore', 'good:live:config.set', 'bad:rehearsal:config.restore'], 'failed rehearsal has no live effect');
      assert.match(refuseStepBeforeStart(step, undefined, bad.dir, true)!, /no sealed sim record/, 'failed rehearsal leaves no valid record');
      ctx.recorder.event('captain.rehearsal.partial', { goodDone: good.end.done, badDone: bad.end.done, tamperRefused: true, calls });
      return { ok: true };
    } catch (error) { return simWorldFailure('isolated port rehearsal failed', String(error)); }
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-59005-PROOF',
  title: 'Both isolated rehearsal paths work',
  async run(ctx) {
    for (const [index, scene] of [first[0]!, second[0]!].entries()) {
      const universeRoot = join(ctx.universeRoot, `rehearsal-${index}`);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scene.run({ ...ctx, universeRoot });
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
