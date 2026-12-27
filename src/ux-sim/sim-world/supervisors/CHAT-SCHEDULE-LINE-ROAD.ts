// CHAT-SCHEDULE-LINE-ROAD — «매주 월요일 9시에 …» in the chat (12-24, real app: a goal card for one document, then web research without
// the schedule tool, then «no schedule was set»). Through the first-line door and the turn's route pin: a full time opens the schedule
// card, a missing time is asked for, «응» goes on to the card, and nothing is registered before the person confirms.
import { draftDoneWhen, noFolderWorld } from '../../../copilot/entry-draft.js';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { PROPOSE_SCHEDULE_SPEC, proposeSchedule } from '../../../domains/chat-schedule.js';
import { resolveTurnRoutePin } from '../../../plugins/core/turn-route-pin.js';
import { COPILOT_DRAFT_PATH, handleCopilot } from '../../../nexus/api/copilot-route.js';
import type { SimWorldScenario } from '../types.js';

const FULL = ['매주 월요일 9시에 이 일을 해줘: 부스 준비 상황 정리', 'Every Friday at 4 pm send me the sales report'];
const OPEN = ['매일 아침 할 일을 정리해 줘', '가끔 부스 준비 상황을 알려 줘', 'Every morning summarize the news'];
const TALK = ['매일 9시에 약을 먹어도 되는지 알려줘'];
const WORK = ['홈페이지 만들어서 배포해 줘', '매일 9시에 울리는 앱 만들어 줘'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-SCHEDULE-LINE-ROAD',
  title: 'A repeating time in the chat opens the schedule card, a missing time is asked for',
  async run(ctx) {
    const policy = loadCopilotPolicy();
    const llm = async () => JSON.stringify({ deliverable: 'a file', doneWhen: [{ kind: 'file', path: 'plan.md', contains: 'x' }], questions: [] });
    const road = async (line: string, before?: { asked: string; answered: string }): Promise<string> => {
      // the goal card is offered for the first line only; inside a conversation the line goes straight to the turn
      if (!before && (await draftDoneWhen(line, { policy, llm, world: noFolderWorld() })).kind === 'goal') return 'goal card';
      const pin = resolveTurnRoutePin(line, [PROPOSE_SCHEDULE_SPEC], undefined, before ? { before } : {});
      return !pin?.skipsResearch ? 'chat, web search first' : pin.mode === 'force' ? 'schedule card' : pin.note?.includes('ONE short question') ? 'asks when' : 'chat';
    };
    const want: Array<[string, string, { asked: string; answered: string }?]> = [...FULL.map(l => [l, 'schedule card'] as [string, string]), ...OPEN.map(l => [l, 'asks when'] as [string, string]), ...WORK.map(l => [l, 'goal card'] as [string, string]),
      ['응', 'schedule card', { asked: OPEN[0]!, answered: '매일 아침 9시로 할까요?' }]];
    const seen = await Promise.all(want.map(async ([line, , before]) => await road(line, before)));
    const card = proposeSchedule({ title: '부스 준비 상황 정리', action: { kind: 'prompt', text: '부스 준비 상황 정리' }, rule: '0 9 * * 1' });
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    ctx.recorder.event('chat-schedule-line-road', { seen, card });
    const wrong = want.flatMap(([line, road], i) => (seen[i] === road ? [] : [[line, seen[i], road]]));
    // a question that only mentions the time is not handed to the schedule tool
    for (const line of TALK) if (resolveTurnRoutePin(line, [PROPOSE_SCHEDULE_SPEC])) wrong.push([line, 'schedule tool', 'answered']);
    // the app's own door for the first line: a greeting gives no goal card
    const door = await handleCopilot(new Request(`http://nexus${COPILOT_DRAFT_PATH}`, { method: 'POST', body: JSON.stringify({ goal: '안녕하세요' }) }), {
      stateRoot: ctx.universeRoot, authorize: () => true, modes: () => Object.keys(policy.modes), start: async () => { throw new Error('nothing starts here'); }, draft: (goal) => draftDoneWhen(goal, { policy, llm, world: noFolderWorld() }),
    });
    const greeted = await door.json() as { kind?: string };
    if (greeted.kind !== 'chat') wrong.push(['안녕하세요', String(greeted.kind), 'chat']);
    if (wrong.length) return { ok: false, diff: JSON.stringify(wrong) };
    return 'proposal' in card && card.proposal.timezone === zone ? { ok: true } : { ok: false, diff: `the card does not use this computer's zone: ${JSON.stringify(card)}` };
  },
}];
