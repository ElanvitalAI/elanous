import { join } from 'node:path';
import { LESSON_CAP, addCandidate, addLesson, fileAgentMemory } from '../../../loop-agent/memory.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STEWARD-LESSON-APPROVE-DECAYS',
  title: 'Steward-mail approval at the lesson cap',
  async run({ universeRoot, seed, engine, recorder }) {
    const stateDir = join(universeRoot, `steward-lessons-${engine}-${seed}`);
    const memory = fileAgentMemory(stateDir, 'steward-mail', 'OP');
    const now = new Date('2026-12-11T06:02:18.327Z');
    for (let i = 0; i < LESSON_CAP; i++) addLesson(memory, 'Recalled lesson', `used:${i}`, 'OP', now);
    memory.writeLessons(memory.lessons().map((lesson, index) => ({
      ...lesson, hits: 1 + (index + seed) % LESSON_CAP,
    })));

    const first = addCandidate(memory, 'brief:request:handover-wait', 'Recurring handover request', now);
    const second = addCandidate(memory, 'brief:ack:decision', 'Recurring acknowledgement classified as a decision', now);
    const rejected = addCandidate(memory, 'brief:question:jev-down', 'Recurring classifier outage', now);
    if (!first || !second || !rejected) return { ok: false, reason: 'seed-candidates', diff: 'missing seeded candidate' };
    memory.writeLessons(memory.lessons().map(lesson => {
      if (lesson.id === first.id) return { ...lesson, id: 'L-66' };
      if (lesson.id === second.id) return { ...lesson, id: 'L-67' };
      return lesson;
    }));

    for (const [verb, id, status] of [
      ['approve', 'L-66', 'active'],
      ['approve', 'L-67', 'active'],
      ['reject', rejected.id, 'rejected'],
    ] as const) {
      const cli = await simCli(
        ['--config-dir', stateDir, 'loop', 'agent', 'steward-mail', 'lesson', verb, id, '--by', 'OP'],
        {
          mode: 'spawn',
          stateRoot: stateDir,
          configRoot: stateDir,
          allowPaths: [['loop', 'agent', 'steward-mail']],
          timeoutMs: 60_000,
        },
      );
      if (cli.exitCode !== 0 || cli.stdout.trim() !== `${id} → ${status}`) {
        return { ok: false, reason: 'lesson-command', diff: cli.stdout + cli.stderr };
      }
      recorder.event('steward-mail.lesson', { id, status, seed, engine });
    }
    const rows = memory.lessons();
    const correct = rows.find(row => row.id === 'L-66')?.status === 'active'
      && rows.find(row => row.id === 'L-67')?.status === 'active'
      && rows.find(row => row.id === rejected.id)?.status === 'rejected'
      && rows.filter(row => row.status === 'active').length === LESSON_CAP;
    return correct ? { ok: true } : { ok: false, reason: 'lesson-ledger-mismatch', diff: JSON.stringify(rows.filter(row => [first.pattern, second.pattern, rejected.pattern].includes(row.pattern))) };
  },
}];
