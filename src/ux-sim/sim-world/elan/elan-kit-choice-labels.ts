import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { createAskDesk } from '../../../kit/elan-organ/ask-desk.js';
import { decisionAskPort } from '../../../kit/elan-organ/live-wiring.js';
import { normalizeOrganEvent } from '../../../work-canvas/organ-event.js';
import { workBoard } from '../../../work-canvas/work-board.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-KIT-CHOICE-LABELS',
  title: 'The Work board shows Go ahead (default) and Hold for a kit approval and closes it after an answer',
  async run(ctx) {
    const organ = 'kit-approval';
    const now = () => new Date('2026-12-06T12:00:00Z');
    const ledger = new DecisionLedger({
      stateDir: join(ctx.universeRoot, 'decisions'), now,
      resolveVersion: () => ({ released: '0.4.6', dev: '0.4.7', codename: null }),
      pointToBus: () => undefined,
    });
    const policy = workCanvasPolicy();
    const raw: unknown[] = [{
      type: 'organ.formed',
      nodes: [{ id: 'scope', label: 'Confirm scope', dept: 'design', deps: [] }],
    }];
    const needs = () => {
      const events = raw.map((event, i) => normalizeOrganEvent(event, organ, i + 1, now()))
        .flatMap(result => 'event' in result ? [result.event] : []);
      return workBoard(events, policy, now()).columns.find(c => c.id === 'needs')!.cards;
    };
    const port = decisionAskPort(organ, () => {}, ledger);
    let choices: { options: string[][]; default: string | null } = { options: [], default: null };
    const desk = createAskDesk({
      organ, run: organ, port: {
        raise: port.raise,
        async answer(id) {
          const open = needs()[0]?.decision;
          if (!open || open.id !== id) return null;
          choices = { options: open.options.map(o => [o.key, o.label]), default: open.default };
          const hold = open.options.find(option => option.label === 'Hold');
          if (!hold) return null;
          ledger.decide(open.id, hold.key, { kind: 'human' });
          return port.answer(id);
        },
      },
      sleep: async () => desk.close(),
      event: event => raw.push(event),
    });
    const answer = await desk.portFor({ role: 'design' }).ask({
      elan: 'design-elan', template: 'design', node: 'scope', card: 'Confirm the scope',
    });
    const observed = { ...choices, answer, remaining: needs().length };
    ctx.recorder.event('elan-kit.choice-labels', observed);
    const expected = { options: [['a', 'Go ahead'], ['b', 'Hold']], default: 'a', answer: 'rejected', remaining: 0 };
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, reason: 'The kit ask did not offer the expected board choices and close after Hold', diff: JSON.stringify(observed) };
  },
}];
