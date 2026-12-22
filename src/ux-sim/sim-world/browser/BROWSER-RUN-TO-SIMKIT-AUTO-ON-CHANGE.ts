import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { browserBridgeAction } from '../../../../apps/desktop/src/browser-pane-handoff.js';
import { BrowserActionError } from '../../../browser-shared/browser-agent-actions.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-RUN-TO-SIMKIT-AUTO-ON-CHANGE',
  title: 'Recipe revisions replay the observed scene before acting and hold on failure',
  async run(ctx) {
    const calls: string[] = [];
    const dom = (id: string) => ({ layer: 'dom', target: { 'data-el': id } });
    const initial = [dom('attach'), dom('choose'), dom('send')];
    const recipe = (steps: unknown[], description = 'Initial recipe') => JSON.stringify({
      name: 'attachment', description, questions: { ready: { type: 'noul' } }, steps,
    });
    const pane = { async agentAction(_action: unknown, args: Record<string, unknown>) {
      calls.push(String(args.selector));
      if (args.selector === '[data-el="choose"]') throw new BrowserActionError('not-found', 'Missing control');
      return { clicked: args.selector };
    } };
    const deps = { ledgerRoot: ctx.universeRoot, hand: {
      allowedApps: ['Picker'],
      async capture() { return { app: 'Picker', width: 1, height: 1, pixels: new Uint8Array(4), regions: [] }; },
      async perform(target: string) { calls.push('screen:' + target); return 'done' as const; },
    } };
    const run = (runId: string, steps: unknown[], description?: string) =>
      browserBridgeAction(pane, 'recipe', { runId, recipe: recipe(steps, description) }, deps);
    const runId = 'demonstration-' + ctx.seed;
    assert.equal((await run(runId, initial)).outcome, 'done');
    const observed = calls.slice();
    const accepted = await run(runId, initial, 'Clarified instructions');
    assert.equal(accepted.outcome, 'done');
    assert.equal((accepted.regression as { status: string }).status, 'passed');
    assert.deepEqual(calls, [...observed, ...observed]);
    calls.length = 0;
    // Each later run discovers the baseline automatically, including a new run id.
    const candidates = [
      [dom('attach'), dom('choose'), dom('cancel')],
      [dom('attach'), { layer: 'screen', target: 'choose' }, dom('send')],
      [],
    ];
    for (const steps of candidates) {
      const held = await run(runId, steps);
      assert.equal(held.outcome, 'needs-human');
      assert.equal((held.regression as { status: string }).status, 'held');
      assert.deepEqual(calls, []);
    }
    const fresh = await run(runId + '-next', candidates[0]!);
    assert.equal(fresh.outcome, 'needs-human');
    assert.deepEqual(calls, []);
    const rows = readFileSync(join(ctx.universeRoot, runId, 'recipe-regressions.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(rows.map(row => row.status), ['passed', 'held', 'held', 'held']);
    assert.doesNotMatch(JSON.stringify(rows), /Clarified instructions/);
    // A failed candidate never replaces the independent baseline.
    assert.equal((await run(runId, initial)).outcome, 'done');
    assert.deepEqual(calls, observed);
    calls.length = 0;
    const dir = join(ctx.universeRoot, 'browser-regressions');
    const baseline = join(dir, readdirSync(dir).find(name => name.endsWith('.simkit.json'))!);
    writeFileSync(baseline, '{}');
    assert.equal((await run(runId, initial)).outcome, 'needs-human');
    assert.deepEqual(calls, []);
    ctx.recorder.event('recipe-regression', { runId, rows });
    return { ok: true };
  },
}, ...(['missing', 'invalid'] as const).map(damage => ({
  id: `BROWSER-RECIPE-BASELINE-${damage.toUpperCase()}`,
  title: `A ${damage} baseline holds revisions until the original scene is restored`,
  async run(ctx) {
    try {
      let actions = 0;
      const pane = { async agentAction(_action: unknown, args: Record<string, unknown>) {
        actions++; return { clicked: args.selector };
      } };
      const recipe = JSON.stringify({ name: 'baseline-recovery', questions: { ready: { type: 'noul' } },
        steps: [{ layer: 'dom', target: { 'data-el': 'submit' } }] });
      const run = (suffix: string) => browserBridgeAction(pane, 'recipe',
        { runId: `baseline-${ctx.seed}-${suffix}`, recipe }, { ledgerRoot: ctx.universeRoot });
      assert.equal((await run('demonstration')).outcome, 'done');
      assert.equal(actions, 1);
      const dir = join(ctx.universeRoot, 'browser-regressions');
      const baseline = join(dir, readdirSync(dir).find(name => name.endsWith('.simkit.json'))!);
      const original = readFileSync(baseline);
      if (damage === 'missing') unlinkSync(baseline);
      else writeFileSync(baseline, '{}');
      for (const suffix of ['revision', 'retry']) {
        const held = await run(suffix);
        assert.equal(held.outcome, 'needs-human');
        assert.equal((held.regression as { status: string }).status, 'held');
        assert.equal(actions, 1, 'A held revision must not touch the browser');
        const rows = readFileSync(join(ctx.universeRoot, `baseline-${ctx.seed}-${suffix}`,
          'recipe-regressions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        assert.deepEqual(rows.map(row => row.status), ['held']);
        assert.match(rows[0].diff, /unavailable or invalid/);
      }
      writeFileSync(baseline, original);
      const recovered = await run('restored');
      assert.equal(recovered.outcome, 'done');
      assert.equal((recovered.regression as { status: string }).status, 'passed');
      assert.equal(actions, 2);
      ctx.recorder.event('recipe-regression-recovery', { damage, held: 2, recovered: true });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    }
  },
} satisfies SimWorldScenario))];
