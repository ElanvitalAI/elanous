// CAPTAIN-MAKES-ELANS-REST-C2 — The second same-kind job applies and records the first job lesson source.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { goalOf } from '../../../kit/grid/captain-live.js';
import { parseAppliedLesson } from '../../../loop-agent/v5/elan-life.js';
import { plainWork } from './grid-work-envelope.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPTAIN-MAKES-ELANS-REST-C2',
  title: 'The second same-kind job applies and records the first job lesson source',
  async run(ctx) {
    try {
      const device = join(ctx.universeRoot, 'captain-lesson-device');
      mkdirSync(device, { recursive: true });
      writeFileSync(join(device, 'first-job.json'), JSON.stringify({ job: 'first-job', kind: 'type-fix', lesson: 'rung=normal; keep the receipt visible' }));

      const secondJob = plainWork({ do: 'Apply the same-kind repair.', write: ['src/a.ts'], done: [{ id: 'D1', text: 'src/a.ts passes' }] });
      const firstLesson = {
        kind: secondJob.kind,
        text: 'rung=normal; keep the receipt visible',
        evidence: [{ batch: 'first-job', envelope: 'first-envelope', evidence: 'first job completed with a visible receipt' }],
      };
      const goal = goalOf(
        { batch: 'second-job', base: '0'.repeat(40) },
        [secondJob],
        undefined,
        undefined,
        new Map([[secondJob.kind, [firstLesson]]]),
      ).goal;
      const record = parseAppliedLesson(goal);

      // C1a: the second job uses the lesson text, independently checked as a literal.
      assert.equal(record?.text, 'rung=normal; keep the receipt visible');
      // C1b: its record identifies the first job, independently checked as a literal.
      assert.equal(record?.sourceJob, 'first-job/first-envelope');
      ctx.recorder.event('lesson-applied', { text: record?.text ?? null, sourceJob: record?.sourceJob ?? null });
      return { ok: true as const };
    } catch (error) {
      return simWorldFailure('lesson was not applied with its first-job source', error instanceof Error ? error.message : String(error));
    }
  },
}];
