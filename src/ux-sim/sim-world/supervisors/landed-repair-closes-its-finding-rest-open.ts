// The proof door and the judge must agree on what counts as a distinct conversation.
import type { GoneFindings, GoneSaid } from '../../../kit/cell-proof/index.js';
import { withSceneProofs } from '../judge/GREEN-BY-SCENE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const run = withSceneProofs(async ({ green, yellow, want, at: { main, landing } }) => {
  const finding = 'The retry is not counted';
  const says = (conversation: string): GoneSaid => ({ brain: 'reader', conversation, now: 'gone', file: 'src/kit/approval.ts', line: 'export const approval = true;', why: 'the evidence is kept' });
  const told = (conversations: string[]): GoneFindings => ({ v: 1, kind: 'gone', pr: 102, head: landing, main, findings: [{ text: finding, readers: conversations.map(says) }] });
  const input = { second: true, earlier: [finding] };
  await green('two-distinct-conversations', { ...input, gone: [told(['reader-a', 'reader-b'])] });
  const same = await yellow('same-conversation-padded', /two different conversations/u, { ...input, gone: [told(['reader-a', ' reader-a '])] });
  want('padded duplicate is not stored', same.stored.some(s => s.includes('two different conversations')), same.stored);
  const blank = await yellow('blank-conversation', /two different conversations/u, { ...input, gone: [told(['reader-a', '   '])] });
  want('blank conversation is not stored', blank.stored.some(s => s.includes('two different conversations')), blank.stored);
});
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'LANDED-REPAIR-CLOSES-ITS-FINDING-REST-OPEN', title: 'Distinct review conversations keep findings open', run }];
