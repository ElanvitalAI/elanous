// CHAT-SCHEDULE-OWN-CLOCK — an Automation set in the chat used to be one crontab line: on Windows it could not be set at all, and on a
// Mac its answer went only to a log file (12-24, measured). Here the real Set door, the real schedule list, the service's clock and a
// real ACP server; only the wall clock and the AI are stand-ins.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAcpServer } from '../../../acp/server.js';
import { runScheduledTurn } from '../../../acp/scheduled-turn.js';
import type { AcpConnectionHandler } from '../../../acp/transport/types.js';
import { ChatClock } from '../../../domains/chat-clock.js';
import { confirmSchedule, proposeSchedule } from '../../../domains/chat-schedule.js';
import { dispatchScheduleManage } from '../../../domains/schedule-manage-tool.js';
import { buildCronLine } from '../../../domains/schedule-registry.js';
import { momentText } from '../../../domains/schedule-words.js';
import { readSchedulesInventory } from '../../../nexus/api/schedules-read.js';
import { getGlobalWorkflowDir } from '../../../workflow-runtime/discovery.js';
import type { SimWorldScenario } from '../types.js';

type Row = { id: string; enabled: boolean; run_via: string; command_full: string };
const rows = async (): Promise<Row[]> => ((await dispatchScheduleManage({ action: 'list' })) as { schedules: Row[] }).schedules.filter(r => r.command_full.includes('chat-schedule-'));
const ask = (title: string, rule = '0 9 * * *') => ({ title, action: { kind: 'prompt', text: `${title}: 오늘 할 일을 정리해 줘` }, rule, timezone: 'Asia/Seoul', conversation: 'talk-1' });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-SCHEDULE-OWN-CLOCK',
  title: 'An Automation set in the chat runs at its time in the service and answers in that conversation',
  async run(ctx) {
    const root = ctx.universeRoot;
    const env = { ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: root };
    const saved = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
    Object.assign(process.env, env);
    const wrong: string[] = [];
    const check = (ok: unknown, what: string): void => { if (!ok) wrong.push(what); };
    const answered: Array<{ sessionId: string; text: string; kind: unknown; approval?: string; tools?: string }> = [];
    const talks = new Set(['talk-1']);
    let holding = false;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const shutdown = new AbortController();
    let connect!: AcpConnectionHandler;
    const server = runAcpServer({
      shutdownSignal: shutdown.signal,
      hasSession: id => talks.has(id),
      transportFactory: async (onConnection) => { connect = onConnection; return { kind: 'in-process', address: 'scene', close: async () => {} }; },
      runTurn: async (turn) => {
        if (turn.userText === '기다려 줘') { holding = true; await gate; }
        const approval = turn.userText.includes('결제') ? await turn.requestApproval({ toolCallId: 'pay', toolName: 'pay' }) : undefined;
        const may = turn.userText.includes('도구') ? await Promise.all(['Read', 'Bash', 'app_deploy', 'creative_generate'].map(async toolName => (await turn.approveTool!({ toolCallId: toolName, toolName })).allowed)) : undefined;
        answered.push({ ...(may ? { tools: may.join() } : {}), sessionId: turn.sessionId, text: turn.userText, kind: (turn.promptMeta?.input_source as { kind?: string } | undefined)?.kind, ...(approval ? { approval } : {}) });
        await turn.push('done');
      },
    });
    try {
      let now = new Date();
      const service = () => new ChatClock({ turn: input => runScheduledTurn(connect, input), now: () => now, hasConversation: id => talks.has(id) });
      const [a, b] = [service(), service()];
      const next = (rule: string, from: Date): Date => { const p = proposeSchedule(ask('x', rule), from); if ('error' in p) throw new Error(p.error); return new Date(p.proposal.nextRuns[0]!); };

      // 1 · Set → one row on the service's clock, no crontab line; twice Set → still one
      const set = await confirmSchedule(ask('아침 정리'));
      check('id' in set, `Set failed: ${JSON.stringify(set)}`);
      await confirmSchedule(ask('아침 정리'));
      const crontab = (): string => (existsSync(join(root, 'crontab')) ? readFileSync(join(root, 'crontab'), 'utf8') : '');
      check((await rows()).length === 1 && (await rows())[0]!.run_via === 'chat-clock' && !crontab().includes('chat-schedule-'), `rows after Set: ${JSON.stringify(await rows())}`);

      // 2 · at its time: once, in the conversation it was asked in, though two services look
      now = new Date(next('0 9 * * *', now).getTime() + 1000);
      const ran = (await Promise.all([a.check(), b.check()])).reduce((x, y) => x + y, 0);
      check(ran === 1 && answered.length === 1 && answered[0]!.sessionId === 'talk-1' && answered[0]!.kind === 'scheduled' && !answered[0]!.text.includes('늦게'), `at its time: ran ${ran} ${JSON.stringify(answered)}`);

      // 3 · the computer was off for three of them: one run, and it says it is late
      const late = new Date(next('0 9 * * *', new Date(now.getTime() + 2 * 86_400_000)).getTime());
      now = new Date(late.getTime() + 3 * 3_600_000);
      await a.check(); await b.check();
      check(answered.length === 2 && answered[1]!.text.includes(`늦게 돌았습니다. ${momentText(late.toISOString(), true, 'Asia/Seoul')}`) && answered[1]!.text.includes('지나간 2번'), `missed: ${JSON.stringify(answered.slice(1))}`);

      // 4 · a new time from the card replaces the old one; Stop stops it
      const changed = await confirmSchedule({ ...ask('아침 정리', '30 10 * * *'), replaces: 'id' in set ? set.id : '' });
      check('id' in changed && (await rows()).length === 1 && (await rows())[0]!.id === changed.id, `changed time: ${JSON.stringify([changed, await rows()])}`);
      if ('id' in changed) await dispatchScheduleManage({ action: 'disable', id: changed.id });
      now = new Date(now.getTime() + 3 * 86_400_000);
      check(await a.check() === 0 && (await rows())[0]!.enabled === false, 'a stopped Automation ran');

      // 5 · one set before this clock keeps its crontab line and gets no second clock; changing it moves it over
      const old = proposeSchedule(ask('옛 예약'));
      if ('error' in old) throw new Error(old.error);
      const line = buildCronLine('0 9 * * *', `bun bin/elanous.mjs workflow run chat-schedule-${old.proposal.id}`);
      if (existsSync(join(root, 'crontab'))) appendFileSync(join(root, 'crontab'), `${line}\n`); else writeFileSync(join(root, 'crontab'), `${line}\n`, { mode: 0o600 });
      mkdirSync(getGlobalWorkflowDir(), { recursive: true });
      writeFileSync(join(getGlobalWorkflowDir(), `chat-schedule-${old.proposal.id}.yaml`), `name: chat-schedule-${old.proposal.id}\ndescription: 옛 예약\nnodes:\n  - id: run\n    prompt: 오늘 할 일을 정리해 줘\n`);
      const again = await confirmSchedule(ask('옛 예약'));
      const mine = (await rows()).filter(r => r.command_full.includes(old.proposal.id));
      check('id' in again && mine.length === 1 && mine[0]!.id === again.id && mine[0]!.run_via === 'crontab', `old one: ${JSON.stringify([again, mine])}`);
      const moved = await dispatchScheduleManage({ action: 'move', id: mine[0]!.id }) as { id?: string; error?: string };
      const after = (await rows()).filter(r => r.command_full.includes(old.proposal.id));
      check(moved.id && after.length === 1 && after[0]!.run_via === 'chat-clock' && !crontab().includes(old.proposal.id), `old one moved: ${JSON.stringify([moved, after])}`);

      // 6 · a step that needs the person is refused while they are away
      await confirmSchedule(ask('결제 보고', '0 11 * * *'));
      now = new Date(next('0 11 * * *', new Date()).getTime() + 1000);
      await a.check();
      check(answered.some(x => x.text.includes('결제') && x.approval === 'cancelled'), `approval: ${JSON.stringify(answered.slice(2))}`);

      // 7 · the person is getting an answer in that conversation: the Automation waits for its end
      const person = runScheduledTurn(connect, { jobId: 'person', sessionId: 'talk-1', text: '기다려 줘', maxMs: 60_000 });
      while (!holding) await new Promise(r => setTimeout(r, 5));
      await confirmSchedule(ask('줄 서기', '0 12 * * *'));
      now = new Date(next('0 12 * * *', now).getTime() + 1000);
      const waits = a.check();
      await new Promise(r => setTimeout(r, 50));
      check(!answered.some(x => x.text.includes('줄 서기')), 'it broke into the answer the person was getting');
      release();
      await Promise.all([person, waits]);
      const order = answered.map(x => (x.text.includes('줄 서기') ? 'automation' : x.text === '기다려 줘' ? 'person' : '')).filter(Boolean);
      check(order.join() === 'person,automation', `order: ${order.join()}`);

      // 8 · nobody there: it reads, and runs no command, publishes nothing and spends nothing, though the person may in the same conversation
      await confirmSchedule(ask('도구 확인', '0 13 * * *'));
      now = new Date(next('0 13 * * *', now).getTime() + 1000);
      await a.check();
      check(answered.find(x => x.text.includes('도구'))?.tools === 'true,false,false,false', `tools: ${JSON.stringify(answered.filter(x => x.tools))}`);

      // 9 · the conversation was deleted: it stops, and says so in the list
      talks.delete('talk-1');
      const before = answered.length;
      now = new Date(next('0 12 * * *', now).getTime() + 1000);
      await a.check();
      const list = readSchedulesInventory({ launchd: () => [], triggerIds: () => new Set() }).filter(r => r.automation?.title === '줄 서기');
      check(answered.length === before && list[0]?.state === 'off' && list[0]?.automation?.conversationGone === true, `deleted conversation: ${JSON.stringify([answered.length - before, list[0]])}`);

      // 10 · it cannot be kept → it is not called scheduled, and the reason is said
      const failed = await confirmSchedule(ask('못 넣는 예약'), { openDb: () => { throw new Error('the disk is full'); } });
      check('error' in failed && failed.error.includes('the disk is full'), `failure: ${JSON.stringify(failed)}`);
      ctx.recorder.event('chat-schedule-own-clock', { answered: answered.map(x => x.text.split('\n')[0]), wrong });
      return wrong.length ? { ok: false, diff: wrong.join(' | ') } : { ok: true };
    } finally {
      shutdown.abort();
      await server;
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  },
}];
