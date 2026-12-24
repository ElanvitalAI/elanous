// The landed repair passes structured refs through the real MsgPost dispatcher.
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { dispatchMsgPost } from '../../../skills/tools/ops-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50691-PROOF',
  title: 'Structured references suggest watches through MsgPost',
  async run(ctx) {
    const deps = { openStore: () => new MsgStore(join(ctx.universeRoot, 'messages.db')) };
    const posted = await dispatchMsgPost({ from: 'TC', to: 'UX', body: 'Please inspect the receipt', kind: 'info', refs: ['pr:#40063', 'await:영수'] }, deps);
    ctx.recorder.event('watch.structured', { to: posted.message?.to, refs: posted.message?.refs, suggestion: posted.suggestedWatch, output: posted.output });
    if (posted.message?.to !== 'UX' || JSON.stringify(posted.message.refs) !== JSON.stringify(['pr:#40063', 'await:영수']) || posted.suggestedWatch !== 'pregate-receipt:40063' || !posted.output.includes('suggest watch pregate-receipt:40063'))
      return simWorldFailure('structured refs did not produce and print the receipt watch', 'structured refs did not produce and print the receipt watch');
    const plain = await dispatchMsgPost({ from: 'TC', to: 'UX', body: 'Ordinary information', kind: 'info' }, deps);
    ctx.recorder.event('watch.plain', { to: plain.message?.to, suggestion: plain.suggestedWatch ?? null, output: plain.output });
    if (!plain.ok || plain.message?.to !== 'UX' || plain.suggestedWatch !== undefined || plain.output.includes('suggest watch'))
      return simWorldFailure('ordinary mail changed or acquired a watch suggestion', 'ordinary mail changed or acquired a watch suggestion');
    return { ok: true };
  },
}];
