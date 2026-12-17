import assert from 'node:assert/strict';
import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  hirePreview, hireWizardDefaults, nextStep, type HireWizardState,
} from '../../../../apps/pwa/src/components/workflows/hire-elan.js';
import { checkElanDraft, readElanTemplate } from '../../../loop-agent/v3/hire-checks.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANVAS-HIRE-ELAN',
  title: 'Hire an Elan and validate Auto and pinned agent.yaml v3 diffs',
  async run(ctx) {
    const path = 'graphs/loop-agents/_templates/mission';
    cpSync(join(import.meta.dir, '../../../..', path), join(ctx.universeRoot, path), { recursive: true });
    const template = readElanTemplate('mission', ctx.universeRoot);

    for (const session of ['machine', 'human'] as const) {
      let state: HireWizardState = {
        ...hireWizardDefaults(), id: 'scout', title: 'Source Scout', soul: 'Find primary sources.',
      };
      assert.equal(state.body, 'auto');
      assert.equal(state.brain, 'auto');
      for (const step of ['identity', 'computer', 'brain', 'browser', 'skills', 'kpi']) {
        assert.equal(state.step, step);
        if (step === 'computer' && session === 'human') state = { ...state, body: { role: 'browser' } };
        if (step === 'brain' && session === 'human') state = { ...state, brain: { model: 'synthetic-pick', effort: 'high' } };
        if (step === 'browser') state = { ...state, browser: session };
        if (step === 'skills') state = { ...state, skills: ['research', 'summarize'] };
        state = nextStep(state);
      }
      assert.equal(state.step, 'preview');
      const { bundle } = hirePreview(state, template);
      const [header, target, hunk, ...lines] = bundle.patch.split('\n--- /dev/null')[0]!.split('\n');
      assert.equal(header, '--- /dev/null');
      assert.equal(target, '+++ b/graphs/loop-agents/_templates/scout/agent.yaml');
      assert.equal(hunk, `@@ -0,0 +1,${lines.length} @@`);
      assert.ok(lines.every(line => line.startsWith('+')));
      const yaml = lines.map(line => line.slice(1)).join('\n') + '\n';
      assert.equal(yaml, bundle.files['agent.yaml']);
      const agent = parse(yaml);
      assert.equal(agent.apiVersion, 'elanous/loop-agent@3');
      assert.equal(agent.mode, 'task');
      assert.equal(agent.identity.id, 'scout');
      assert.equal(agent.identity.title, 'Source Scout');
      assert.deepEqual(agent.allow.skills, ['research', 'summarize']);
      // Auto omits both keys. Only the person's explicit catalog selection may supply a model.
      assert.deepEqual(agent.ports, session === 'machine'
        ? { browser: { session: 'machine' } }
        : { body: { role: 'browser' }, brain: { model: 'synthetic-pick', effort: 'high' }, browser: { session: 'human' } });
      assert.doesNotMatch(yaml, /\b(?:host|hostname|model_id)\s*:/iu);
      assert.equal(agent.brain, undefined);
      if (session === 'machine') assert.doesNotMatch(yaml, /\bmodel\s*:/iu);

      const report = checkElanDraft(bundle, template);
      ctx.recorder.event('hire.preview', { session, ok: report.ok, issues: report.issues });
      assert.deepEqual(report.issues, []);
      assert.equal(report.ok, true);
    }
    return { ok: true };
  },
}];
