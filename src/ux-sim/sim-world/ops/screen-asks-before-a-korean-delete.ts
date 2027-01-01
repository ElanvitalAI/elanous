import { createScreenChatGate } from '../../../../apps/pwa/src/lib/chat-screen-gate.js';
import type { SimWorldScenario } from '../types.js';

const ASKED = ['파일을 지워 줘', '휴지통을 비워 줘', '초안을 버려 줘', '메일을 보내 줘', '십만 원 송금해 줘', '예약을 취소해 줘', 'delete the file'];
const PLAIN = ['지금 화면을 보여 줘', '지도를 열어 줘', 'read the note'];

/** The person says no at every question. What was asked about must not have run. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCREEN-ASKS-BEFORE-A-KOREAN-DELETE', title: 'A screen task that deletes, sends or pays asks first, also in the way people say it in Korean',
  run: async ({ recorder }) => {
    const ran: string[] = [], asked: string[] = [];
    let now = '';
    const gate = createScreenChatGate({
      consent: { granted: () => true, grant() {} }, providers: { screen: 'screen service', voice: 'voice service' }, ask: async () => true, emit() {},
      confirm: async () => { asked.push(now); return false; }, run: async () => { ran.push(now); throw new Error('the scene stops here'); },
    });
    for (now of [...ASKED, ...PLAIN]) await gate.submit({ text: `:screen Finder: ${now}`, via: 'text' });
    recorder.event('screen-tasks', { asked, ran });
    return { ok: JSON.stringify([asked, ran]) === JSON.stringify([ASKED, PLAIN]), diff: `Asked first: ${asked.join(' · ')} · ran at once: ${ran.join(' · ')}` };
  },
}];
