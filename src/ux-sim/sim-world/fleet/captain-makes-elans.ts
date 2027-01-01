import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordLessons, recallLessons } from '../../../kit/grid/lessons.js';
import { goalOf } from '../../../kit/grid/captain-live.js';
import { parseAppliedLesson } from '../../../loop-agent/v5/elan-life.js';
import { plainWork } from './grid-work-envelope.js';
import { simWorldScenarios as roles } from './captain-makes-elans-rest-c1.js';
import { simWorldScenarios as reuse } from './captain-makes-elans-rest-c3.js';
import { simWorldScenarios as rest } from './captain-makes-elans-rest-c4.js';
import { simWorldScenarios as unavailable } from './captain-makes-elans-rest-e1.js';
import { simWorldScenarios as c2 } from './captain-makes-elans-rest-c2.js';
import { simWorldScenarios as e2 } from './grid-remembers-once.js';
import { simWorldScenarios as u1 } from './captain-makes-elans-rest-u1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPTAIN-MAKES-ELANS',
  title: 'Captain joins role Elans, remembers safely, reuses and rests them',
  async run(ctx) {
    try {
      const cases = [
        ['C1', roles[0]!, ctx.seed], ['C2', c2[0]!, ctx.seed], ['C3', reuse[0]!, ctx.seed],
        ['C4', rest[0]!, ctx.seed], ['E1', unavailable[0]!, ctx.seed], ['E2', e2[0]!, ctx.seed],
        ['U1-seed-1', u1[0]!, 1], ['U1-seed-2', u1[0]!, 2],
      ] as const;
      for (const [name, scene, seed] of cases) {
        const root = join(ctx.universeRoot, name);
        mkdirSync(root, { recursive: true });
        const result = await scene.run({ ...ctx, universeRoot: root, seed });
        if (!result.ok) return simWorldFailure(`${name}: ${result.diff}`, result.reason);
        ctx.recorder.event('captain-makes-elans.case', { name, scenario: scene.id, seed });
      }
      const root = join(ctx.universeRoot, 'lessons');
      mkdirSync(join(root, 'land-graph'), { recursive: true });
      writeFileSync(join(root, 'land-graph', 'customer-names.txt'), 'Example Customer\n');
      const work = plainWork({ do: 'Repair the same kind of work.', write: ['src/a.ts'], done: [{ id: 'D1', text: 'Repair passes' }] });
      recordLessons(root, 'first-job', work, 'first-envelope', [
        { text: 'Keep the receipt visible', evidence: 'First repair passed' },
        { text: `Use sk-proj-${'a'.repeat(32)}`, evidence: 'First repair passed' },
        { text: 'Help Example Customer', evidence: 'First repair passed' },
      ], []);
      const lessons = recallLessons(root, []);
      assert.deepEqual(lessons.map(l => l.text), ['Keep the receipt visible']);
      const goal = goalOf({ batch: 'second-job', base: '0'.repeat(40) }, [work], undefined, undefined, new Map([[work.kind, lessons]])).goal;
      const applied = parseAppliedLesson(goal);
      assert.equal(applied?.text, 'Keep the receipt visible');
      assert.equal(applied?.sourceJob, 'first-job/first-envelope');
      ctx.recorder.event('lesson-applied', { text: applied.text, sourceJob: applied.sourceJob });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('captain makes Elans', error instanceof Error ? error.stack ?? error.message : String(error));
    }
  },
}];
