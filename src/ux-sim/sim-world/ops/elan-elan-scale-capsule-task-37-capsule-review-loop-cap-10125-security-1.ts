import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cardsRoot, loadCard } from '../../../loop-agent/card.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const expectedGoal = 'review-required 로 기다리는 PR 마다 리뷰가 돌고 있거나 결과가 있다 · 리뷰어가 모두 막힌 PR 은 판정국 카드가 나가 있다 · 이번 캡슐의 일회성 명령: eln self review 43188 --json';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-ELAN-SCALE-CAPSULE-TASK-37-CAPSULE-REVIEW-LOOP-CAP-10125-SECURITY-1',
    title: 'Read the review-loop goal without changing its bytes',
    async run(ctx) {
      const root = cardsRoot(ctx.universeRoot);
      const dir = join(root, 'review-loop');
      const file = join(dir, 'goal.yaml');
      const original = readFileSync(join(cardsRoot(), 'review-loop', 'goal.yaml'));
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, original);

      const card = loadCard('review-loop', root);
      const unchanged = readFileSync(file).equals(original);
      ctx.recorder.event('review-loop.read', { id: card.id, goal: card.goal, unchanged });
      if (card.id !== 'review-loop' || card.goal !== expectedGoal || !unchanged) {
        return simWorldFailure('review-loop goal mismatch', 'Expected the exact goal and unchanged file bytes');
      }

      const missing = join(root, 'missing-card', 'goal.yaml');
      let rejected = false;
      try {
        loadCard('missing-card', root);
      } catch (error) {
        rejected = error instanceof Error && error.message === `no card ${missing}`;
      }
      if (!rejected || existsSync(missing)) {
        return simWorldFailure('missing card handling changed', 'Expected a no card error without creating a goal');
      }
      return { ok: true };
    },
  },
];
