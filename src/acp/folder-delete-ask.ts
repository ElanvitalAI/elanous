// CHAT-DELETES-A-FOLDER — the question before a folder is deleted, and the yes that is worth this one delete (folder-delete.ts).
import { debug } from '../debug/log.js';
import type { AskWords } from '../shell-primitive/closed-place.js';
import { planDelete, withAgreedDelete } from '../shell-primitive/folder-delete.js';
import type { AcpToolApprovalResult, AcpToolDenialReason } from './tool-approval.js';

const ASKED_MOST = 3; // not-policy: a folder that changes each time while the question stands is not asked about for ever
const CHANGED = { en: 'Something in it changed while you were asked, so here it is again. ', ko: '묻는 동안 안의 내용이 바뀌어 다시 물어요. ' };
const refused = (why: AskWords): { error: string; code: string } => ({ code: 'folder-delete-refused', error: `This delete did NOT happen; everything is still there. ${why.en}. Tell the person so (${why.ko}).` });

export async function deleteAfterYes(input: {
  readonly command: string; readonly cwd: string;
  ask(command: string, words: AskWords): Promise<AcpToolApprovalResult>;
  run(command: string): Promise<unknown>;
  denied(reason: AcpToolDenialReason): unknown;
  stopped(): boolean;
}): Promise<unknown> {
  const note = (did: string, more: object = {}): void => { debug.log('acp.approval', 'folder-delete', { did, ...more }); };
  let plan = await planDelete(input.command, input.cwd);
  for (let n = 0; n < ASKED_MOST; n += 1) {
    if ('refused' in plan) { note('refused'); return refused(plan.refused); }
    const { command, print, words } = plan;
    const answer = await input.ask(command, n ? { en: CHANGED.en + words.en, ko: CHANGED.ko + words.ko } : words);
    if (!answer.allowed) { note('no', { reason: answer.reason }); return input.denied(answer.reason); }
    plan = await planDelete(input.command, input.cwd);
    if (input.stopped()) return input.denied('cancelled');
    if (!('refused' in plan) && plan.print === print && plan.command === command) {
      note('yes', { files: plan.files });
      return withAgreedDelete(command, () => input.run(command));
    }
    note('changed');
  }
  return refused({ en: 'The folder keeps changing while the person is asked', ko: '묻는 동안 폴더 내용이 계속 바뀌어요' });
}
