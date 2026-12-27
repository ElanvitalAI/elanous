import { outputCardFromToolOutput } from '../../../../apps/pwa/src/lib/output-card.js';
import { pushToolCards, type ChatBlock } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import { simWorldScenarios as original } from './rtcu-output-first-card-next.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49587',
  title: 'Tool output cards require a replay and recovery for blocked statuses',
  async run(ctx) {
    const failures: string[] = [];
    const card = {
      kind: 'rtcu.output-card@1', title: 'Notes', result: 'Result', status: 'done',
      ref: { run: `run-${ctx.seed}`, graph: 'chat', node: 'hand' }, buttons: [],
      evidence: { mode: 'background', frameHashes: ['frame'] },
      replay: { href: 'elanous://replay', label: 'View process' },
    };
    const cases = [
      { name: 'done', value: card, expected: 1 },
      ...(['failed', 'needs-human'] as const).flatMap(status => [
        { name: `${status} valid`, value: { ...card, status, blocked: { what: 'Blocked', humanAction: 'Sign in' } }, expected: 1 },
        { name: `${status} missing blocked`, value: { ...card, status }, expected: 0 },
        { name: `${status} empty action`, value: { ...card, status, blocked: { what: 'Blocked', humanAction: '' } }, expected: 0 },
        { name: `${status} empty what`, value: { ...card, status, blocked: { what: '', humanAction: 'Sign in' } }, expected: 0 },
        { name: `${status} empty replay`, value: { ...card, status, blocked: { what: 'Blocked', humanAction: 'Sign in' }, replay: { ...card.replay, href: '' } }, expected: 0 },
      ]),
      { name: 'done empty replay', value: { ...card, replay: { ...card.replay, href: '' } }, expected: 0 },
    ];
    for (const row of ['C1', 'E1', 'U1'] as const) {
      const problems: string[] = [];
      for (const item of cases) {
        const raw = { content: [{ type: 'text', text: JSON.stringify({ card: item.value }) }] };
        let count: number;
        if (row === 'U1') {
          const blocks: ChatBlock[] = [];
          pushToolCards(blocks, raw);
          count = blocks.filter(b => b.kind === 'output_card').length;
        } else count = outputCardFromToolOutput(raw) ? 1 : 0;
        if (count !== item.expected) problems.push(`${item.name}: expected ${item.expected} card, observed ${count}`);
      }
      if (problems.length) failures.push(`${row}: ${problems.join('; ')}`);
    }
    const previous = await original[0]!.run(ctx);
    if (!previous.ok) failures.push(`C1/E1/U1: original voice and chat scene expected green, observed ${JSON.stringify(previous)}`);
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];