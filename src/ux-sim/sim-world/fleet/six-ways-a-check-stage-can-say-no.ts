import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const document = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'seminar' }, spec: {
  goal: 'Prepare the seminar timetable; the second speaker is at 15:00.',
  bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } },
  topology: { pattern: 'sequential', stages: [{ name: 'draft', body: 'maker' }, { name: 'check', body: 'checker' }, { name: 'publish', body: 'maker' }] }, failure: { retry: 1 },
} });
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'SIX-WAYS-A-CHECK-STAGE-CAN-SAY-NO', title: 'A seminar check can send a timetable back', async run() {
  for (const mode of ['repair', 'missing', 'exhausted', 'transport'] as const) {
    const calls: { id: string; prompt: string }[] = [];
    let checks = 0;
    const result = await runUnionDocument(document, { now: Date.now, record() {}, async launch({ task }) {
      calls.push({ id: task.taskId, prompt: task.prompt });
      if (task.taskId === 'one-answer-synthesis') return { ok: true, output: 'Second speaker at 15:00.' };
      if (task.taskId.includes(':check#')) {
        checks++;
        if (mode === 'missing') return { ok: true, output: 'I looked at the timetable.' };
        if (mode === 'transport' && checks === 1) return { ok: false, output: 'Wrong: second speaker at 15:00.' };
        return { ok: true, output: JSON.stringify(checks === 1 || mode === 'exhausted' ? { pass: false, finding: 'Wrong: second speaker at 15:00.' } : { pass: true, finding: '' }) };
      }
      return { ok: true, output: task.taskId.includes(':draft#1') ? 'Second speaker at 14:00.' : 'Second speaker at 15:00.' };
    } });
    const observed = JSON.stringify({ result, calls });
    const drafts = calls.filter(c => c.id.includes(':draft#'));
    const publish = calls.find(c => c.id.includes(':publish#'));
    if (mode === 'missing') {
      if (checks !== 2 || result.record.endReason !== 'failed' || !result.final?.open.some(s => s.includes('not checked')) || publish) return simWorldFailure(`C2 expected one clarification then not checked, no publish; observed ${observed}`);
    } else if (mode === 'exhausted') {
      if (checks !== 2 || result.record.endReason !== 'failed' || !result.final?.open.some(s => s.includes('Wrong: second speaker at 15:00')) || publish) return simWorldFailure(`E1 expected final finding open after retry, no publish; observed ${observed}`);
    } else if (result.record.endReason !== 'done' || drafts.length !== 2 || !drafts[1]!.prompt.includes('Wrong: second speaker at 15:00') || !publish?.prompt.includes('Second speaker at 15:00.')) return simWorldFailure(`C1 U1 expected finding returned and corrected timetable passed on (${mode}); observed ${observed}`);
    if (drafts.some(c => c.prompt.includes('Reply with a JSON object'))) return simWorldFailure(`Expected no verdict request to makers; observed ${observed}`);
  }
  return { ok: true };
} }];
