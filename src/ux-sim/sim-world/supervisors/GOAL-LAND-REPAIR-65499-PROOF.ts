import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildBoundedInterviewCard, runBoundedInterview } from '../../../graph-runner/app-build/bounded-interview.js';
import { writeDesignCards } from '../../../app-build-docs/cards-file.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65499-PROOF',
  title: 'Conditional sheet answers survive in design cards',
  async run() {
    const project = mkdtempSync(join(tmpdir(), 'land-repair-65499-'));
    try {
      const ask = 'Build a booking app';
      const card = buildBoundedInterviewCard({ ask, assumptions: [] });
      const active = await runBoundedInterview({ ask, card, askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'everyone', concurrency: 'surge' } }) });
      if (active.selections.concurrency !== 'surge' || !writeDesignCards(project, { card, selections: active.selections })) return simWorldFailure('The active conditional answer was not saved');
      const path = join(project, '.elanous', 'design', 'cards.json');
      const asked = JSON.parse(readFileSync(path, 'utf8')).questions.asked as Array<{ question: string; answer: string }>;
      if (!asked.some(row => row.question === 'How many people will use it at once?' && row.answer === 'A sudden surge')) return simWorldFailure('The design card omitted the active conditional answer');
      const inactive = await runBoundedInterview({ ask, card, askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'link', concurrency: 'surge' } }) });
      if (inactive.selections.concurrency !== undefined || !writeDesignCards(project, { card, selections: inactive.selections })) return simWorldFailure('The inactive answer was not omitted');
      const next = JSON.parse(readFileSync(path, 'utf8')).questions.asked as Array<{ question: string }>;
      if (next.some(row => row.question === 'How many people will use it at once?')) return simWorldFailure('An inactive question remained in the design card');
      let rejected = false;
      try { await runBoundedInterview({ ask, card, askUser: async () => ({ kind: 'unknown' } as never) }); } catch { rejected = true; }
      if (!rejected) return simWorldFailure('An unknown reply was treated as success');
      return { ok: true };
    } finally { rmSync(project, { recursive: true, force: true }); }
  },
}];
