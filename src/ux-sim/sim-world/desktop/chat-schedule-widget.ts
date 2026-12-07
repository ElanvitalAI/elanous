import { buildCoreTools } from '../../../domains/core-tools.js';
import { dispatchScheduleManage } from '../../../domains/schedule-manage-tool.js';
import { handleChatScheduleConfirm } from '../../../nexus/api/chat-schedule-confirm.js';
import { scheduleProposalFromOutput } from '../../../../apps/pwa/src/lib/rich-widgets.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import type { SimWorldScenario } from '../types.js';

const input = { title: 'Fictional weekly R&D report', action: { kind: 'organ', organ: 'weekly-rnd-rollup', mission: 'Prepare the fictional weekly R&D report.' }, rule: '0 8 * * 1', timezone: 'Asia/Seoul' };
const post = (body: unknown) => new Request('http://daemon/v1/schedules/confirm', { method: 'POST', body: JSON.stringify(body) });
const withUniverse = async <T>(root: string, fn: () => Promise<T>): Promise<T> => {
  const before = { state: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE, config: process.env.ELANOUS_CONFIG_DIR, tz: process.env.TZ };
  process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; process.env.ELANOUS_CONFIG_DIR = root; process.env.TZ = 'UTC';
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries({ ELANOUS_STATE_DIR: before.state, ELANOUS_STATE_DIR_SOURCE: before.source, ELANOUS_CONFIG_DIR: before.config, TZ: before.tz })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'chat-schedule-widget', title: 'Chat tool proposes a timezone aware schedule, card confirms once into the schedule door', engines: ['legacy'],
    async run(ctx) { return withUniverse(ctx.universeRoot, async () => {
      const output = await buildCoreTools().dispatch('propose_schedule', input);
      const card = scheduleProposalFromOutput(output);
      const before = await dispatchScheduleManage({ action: 'list' }) as { count: number };
      const response = await handleChatScheduleConfirm(post(input));
      const confirmed = await response.json() as { id?: string };
      const after = await dispatchScheduleManage({ action: 'list' }) as { count: number; schedules: Array<{ id: string; cron: string | null }> };
      const cli = spawnElanousSync(['--config-dir', ctx.universeRoot, 'schedule', 'list', '--json'], { stateDir: ctx.universeRoot, cwd: process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      const cliRows = cli.status === 0 ? JSON.parse(String(cli.stdout)) as { schedules: Array<{ id: string }> } : null;
      const expected = ['2026-12-13T23:00:00.000Z', '2026-12-20T23:00:00.000Z', '2026-12-27T23:00:00.000Z'];
      const fixed = await buildCoreTools().dispatch('propose_schedule', input); // live clock is later; fixed clock is checked in the edge scene
      ctx.recorder.event('chat-schedule', { before: before.count, after: after.count, card: card?.id, schedule: confirmed.id, cli: cliRows?.schedules.some(row => row.id === confirmed.id), expected, tool: !!fixed });
      const ok = !!card && card.nextRuns.length === 3 && after.count === before.count + 1 && after.schedules.some(row => row.id === confirmed.id && row.cron === '0 23 * * 0') && cliRows?.schedules.some(row => row.id === confirmed.id) === true;
      return ok ? { ok: true } : { ok: false, diff: 'Tool, card, confirm, and CLI list did not agree.' };
    }); } },
  { id: 'chat-schedule-widget-edge', title: 'Double confirm and policy refusals keep a single row; UTC host still previews KST', engines: ['legacy'],
    async run(ctx) { return withUniverse(ctx.universeRoot, async () => {
      const { proposeSchedule } = await import('../../../domains/chat-schedule.js');
      const fixed = proposeSchedule(input, new Date('2026-12-07T12:00:00.000Z'));
      const before = await dispatchScheduleManage({ action: 'list' }) as { count: number };
      const pair = await Promise.all([handleChatScheduleConfirm(post(input)), handleChatScheduleConfirm(post(input))]);
      const ids = await Promise.all(pair.map(async r => (await r.json() as { id?: string }).id));
      const badRule = await handleChatScheduleConfirm(post({ ...input, rule: '61 8 * * 1' }));
      const badAction = await handleChatScheduleConfirm(post({ ...input, action: { kind: 'shell', command: 'echo no' } }));
      const after = await dispatchScheduleManage({ action: 'list' }) as { count: number };
      const prompt = { ...input, title: 'Fictional prompt follow-up', action: { kind: 'prompt', text: 'Summarize fictional R&D delays.' } };
      const promptResult = await (await handleChatScheduleConfirm(post(prompt))).json() as { id?: string };
      const { findWorkflow } = await import('../../../workflow-runtime/discovery.js');
      const promptProposal = proposeSchedule(prompt);
      const workflow = 'proposal' in promptProposal ? findWorkflow(`chat-schedule-${promptProposal.proposal.id}`) : undefined;
      const organProposal = proposeSchedule(input);
      const organWorkflow = 'proposal' in organProposal ? findWorkflow(`chat-schedule-${organProposal.proposal.id}`) : undefined;
      const runs = 'proposal' in fixed ? fixed.proposal.nextRuns : [];
      ctx.recorder.event('chat-schedule-edge', { ids, after: after.count, runs, badRule: badRule.status, badAction: badAction.status });
      const ok = ids[0] === ids[1] && !!ids[0] && after.count === before.count + 1 && !!promptResult.id && workflow?.definition.nodes?.[0]?.id === 'run' && organWorkflow?.definition.nodes?.[0]?.id === 'run' && badRule.status === 400 && badAction.status === 400 && JSON.stringify(runs) === JSON.stringify(['2026-12-13T23:00:00.000Z', '2026-12-20T23:00:00.000Z', '2026-12-27T23:00:00.000Z']);
      return ok ? { ok: true } : { ok: false, diff: 'Idempotency, policy, prompt workflow, or timezone preview failed.' };
    }); } },
];
