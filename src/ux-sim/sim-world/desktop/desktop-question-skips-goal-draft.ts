import type { SimWorldScenario } from '../types.js';

// CUSTOMER-A-REHEARSAL-1208 D9 — the first line of an empty desktop conversation goes to the conductor's goal draft (one brain call).
// Rehearsal 2 on mbpo (13:10): «로봇사업부 과제 몇 개야?» — a plain question — waited ~15 s for the draft and came back as a GOAL
// card («Just chat instead» had to be clicked) before the chat answered. A question is a chat line: no brain call, no card.
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'DESKTOP-QUESTION-SKIPS-GOAL-DRAFT', title: 'A question as the first desktop line is a chat line at once — no goal-draft brain call, no goal card',
    async run(ctx) {
      const { draftDoneWhen, noFolderWorld } = await import(new URL('../../../copilot/entry-draft.ts', import.meta.url).href);
      const { loadCopilotPolicy } = await import(new URL('../../../copilot/goal.ts', import.meta.url).href);
      const policy = loadCopilotPolicy();
      let calls = 0;
      // a brain that would turn anything into a goal (what happened on mbpo)
      const llm = async () => { calls += 1; return JSON.stringify({ doneWhen: [{ kind: 'file', path: 'a.md', why: 'x' }, { kind: 'file', path: 'b.md', why: 'y' }, { kind: 'file', path: 'c.md', why: 'z' }], deliverable: 'answer', questions: [] }); };
      const ask = (line: string) => draftDoneWhen(line, { policy, llm, world: noFolderWorld() });
      const questions = ['로봇사업부 과제 몇 개야?', '지연된 과제는 뭐야', 'How many tasks are delayed?', '이번 주 예산 얼마야？'];
      const verdicts: Record<string, string> = {};
      for (const q of questions) verdicts[q] = (await ask(q)).kind;
      const questionCalls = calls;
      // FIRST-LINE-OPENS-THE-APP: «아뜰리에 열어 줘» came back as a work card on Windows (12-24). Opening or closing something is done by the chat.
      const orders = ['아뜰리에 열어 줘', '위브 열어줘', '터미널 두 개 띄워 줘', '브라우저 켜 줘.', '디자인 좀 열어 주세요', '다 닫아 줘', '터미널 두 개 띄우고 위브 닫아 줘', '디자인 닫고 브라우저 열어 줘', '계약서 열어 줘', '디자인 보여 줘', '위브 보여 주세요', '이번 달 광고 보여 줘', '설정 닫아줘요', 'Open the terminal', 'please close everything'];
      for (const line of orders) verdicts[line] = (await ask(line)).kind;
      // BROWSER-ASK-IS-A-CHAT-LINE: this very line became a work card that promised a file (Windows, 12-24 22:41).
      const web = ['브라우저에서 https://www.example.com 을 열고, 안내 창이 있으면 닫고, 요금 페이지로 가서 요금 표를 읽어 요금제 이름을 알려 줘. 로그인은 하지 마.', 'https://shop.example.com/test 에서 사진을 올리고 3D 를 만들어 저장해 줘', '브라우저에서 스피커 사진으로 3D 를 만들어 저장해 줘', 'Open www.example.com and save the price table', 'In the browser, make a 3D model and save it', 'https://www.meshy.ai 에서 이 스피커 사진으로 3D 를 만들어 GLB 로 저장해 줘', 'https://shop.example.com 페이지를 읽어 표를 만들어 줘'];
      for (const line of web) verdicts[line] = (await ask(line)).kind;
      // BOOTH-ASK-IS-A-CHAT-LINE: the first of these became a card for a written document (Windows, 12-24 23:49).
      const booth = ['3월 전시에 낼 3×3m 부스 세 안 보여줘. 스마트 스피커 신제품이고 활기찬 분위기, 안내대 하나', '이 사진을 3D 소품으로 만들어 줘', '3×3 m 부스 왼쪽 벽 앞에 1.2 m 높이로 놓아 줘', '이 부스로 제안서 PDF 를 만들어 줘', '부스를 4×3 m 로 넓혀 줘', 'Show me three ideas for a 3 x 3 m booth', 'Make three booths for the spring fair'];
      for (const line of booth) verdicts[line] = (await ask(line)).kind;
      const orderCalls = calls - questionCalls;
      // A page that takes bookings or sign-ups is made in the chat (#56621); FIRST-LINE-MAKES-A-WORKING-BOOKING-PAGE walks such a line to a page that works.
      for (const line of ['부스 예약 홈페이지 만들어 줘', '온라인으로 신청받는 페이지 만들어서 열어 줘']) verdicts[line] = (await ask(line)).kind;
      const work: Record<string, string> = {};
      for (const line of ['부스 운영 보고서를 문서로 만들어 줘', 'Write a report about our booth', '3D 게임 만들어 줘']) work[line] = (await ask(line)).kind;
      for (const line of ['https://example.com 같은 홈페이지 만들어서 배포해 줘', 'https://example.com 처럼 우리 가게 웹사이트를 두 개 만들어 줘', 'Make a homepage like https://example.com and publish it', 'http://127.0.0.1:5173 화면의 글자를 크게 해 줘', 'http://localhost:3000 에서 단추 버그 고쳐 줘', 'Fix the header of https://shop.example.com', '브라우저에서 도는 게임 만들어 줘', '터미널 열어서 테스트 돌려 줘', '디자인 열고 포스터 만들어 줘', '터미널에서 테스트 돌리고 브라우저 열어줘', '다 끝나면 브라우저 열어 줘', '가게 소개 글 써서 보여 줘', '테스트 돌리고 결과 알려줘', 'Open the project and fix the login page', 'open a file and write a summary to it', 'open the terminal to run tests', 'Show me a homepage for my bakery']) work[line] = (await ask(line)).kind;
      // a service that is only named («Meshy 에서 …») goes to the brain; what it is told there must not contradict itself
      let told = '';
      const named = (await draftDoneWhen('Meshy 에서 이 스피커 사진으로 3D 를 두 개 만들어 GLB 로 저장해 줘', { policy, world: noFolderWorld(), llm: async (system: string) => { told = system; return '{"reply": true}'; } })).kind;
      verdicts['Meshy, by name'] = named === 'chat' && told.includes('on a website that the line names') && told.includes('This sentence wins') ? 'chat' : 'goal';
      const goal = (await ask('주간 R&D 취합으로 이번 주 보고 패키지 만들어줘')).kind;
      const ok = Object.values(verdicts).every(k => k === 'chat') && questionCalls === 0 && orderCalls === 0 && Object.values(work).every(k => k === 'goal') && goal === 'goal';
      ctx.recorder.event('desktop.question-skips-goal-draft.check', { ok, verdicts, questionCalls, orderCalls, work, goal });
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ verdicts, questionCalls, orderCalls, work, goal }) };
    } },
];
