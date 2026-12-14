import { join } from 'node:path';
import { Command } from 'commander';
import { registerMsgCommands } from '../../../cli/msg-cli.js';
import { pendingDiverted } from '../../../msg/diverted-mail.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { gatePost, storeGateDeps } from '../../../msg/post-gate.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const ID = 'SUBAGENT-MAIL-TO-OP-BECOMES-WAKE';

function mailbox(ctx: SimWorldScenarioContext, env: Record<string, string> = {}) {
  const openStore = () => new MsgStore(join(ctx.universeRoot, 'messages.db'));
  const divertedRoot = join(ctx.universeRoot, 'diverted');
  const run = async (...args: string[]) => {
    const program = new Command();
    const output: string[] = [];
    const errors: string[] = [];
    registerMsgCommands(program, {
      openStore, openReadStore: openStore, divertedRoot, env, cwd: () => ctx.universeRoot,
      callerSeat: () => null, postOfficeStateRoot: ctx.universeRoot, questionPolicy: null,
      out: { log: (line) => output.push(line), error: (line) => errors.push(line) },
      registerLogSink: async () => undefined,
      setExitCode: (code) => { throw new Error(`msg exit ${code}: ${errors.join('\n')}`); },
      wake: async (address, msgId) => ({ wake: 'none', source: 'unresolved', address, msgId, result: 'skipped-test-universe' }),
    });
    await program.parseAsync(['msg', ...args, '--json'], { from: 'user' });
    return JSON.parse(output.at(-1)!);
  };
  return { openStore, divertedRoot, run };
}

function check(ctx: SimWorldScenarioContext, name: string, ok: boolean) {
  ctx.recorder.event('elan-comm.check', { name, ok });
  return ok ? { ok: true as const } : { ok: false as const, reason: name, diff: `${name}: expected true, observed false` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'OP self-mail keeps reports and reply requests in the mailbox',
  async run(ctx) {
    const { run, divertedRoot } = mailbox(ctx);
    const kinds = ['report', 'status', 'receipt', 'decision', 'question', 'alert', 'info'];
    const posted = [];
    for (const kind of kinds) {
      posted.push(await run('post', kind, '--from', 'OP', '--to', 'OP', '--kind', kind,
        ...(kind === 'info' ? ['--needs-reply'] : ['--no-needs-reply']), '--no-reply-to'));
    }
    const rows = await run('list', '--to', 'OP');
    const wakes = pendingDiverted('self-wake', 'OP', divertedRoot);
    ctx.recorder.event('elan-comm.observed', { posted, rows, wakes });
    return check(ctx, 'seven mailbox rows and zero wakes',
      posted.every((row) => Number.isInteger(row.id) && row.id > 0)
      && JSON.stringify(rows.map((row: { kind: string }) => row.kind).sort()) === '["alert","decision","info","question","receipt","report","status"]'
      && rows.some((row: { kind: string; needsAck: boolean }) => row.kind === 'info' && row.needsAck === true)
      && wakes.length === 0);
  },
}, {
  id: `${ID}-EDGES`,
  title: 'Reminder wakes retain trace IDs and coach, proxy, and crown keep their routes',
  async run(ctx) {
    const { run, openStore, divertedRoot } = mailbox(ctx);
    const notice = await run('post', '⏰ 13:20 check', '--from', 'OP', '--to', 'OP', '--kind', 'notice');
    const info = await run('post', 'check again', '--from', 'OP', '--to', 'OP', '--kind', 'info');
    const coach = await run('post', 'board', '--from', 'CLAUDE-OP', '--to', 'OP', '--kind', 'coach');
    const proxy = await run('post', 'proxy decision', '--from', 'CLAUDE-OP', '--to', 'OP', '--kind', 'decision');
    const store = openStore();
    try {
      const crown = gatePost({ entrance: 'cli', envelope: {
        from: 'OP', to: 'OP', kind: 'notice', body: 'crown relay', crownDirective: '1',
      } }, storeGateDeps(store, divertedRoot));
      const wakes = pendingDiverted('self-wake', 'OP', divertedRoot);
      const rows = await run('list', '--to', 'OP');
      ctx.recorder.event('elan-comm.observed', { notice, info, coach, proxy, crown, wakes, rows });
      return check(ctx, 'reminders, coach note, proxy decision, and crown route',
        notice.diverted === 'self-wake' && info.diverted === 'self-wake'
        && typeof notice.wakeId === 'string' && typeof info.wakeId === 'string' && notice.wakeId !== info.wakeId
        && wakes.length === 2 && wakes[0]?.wakeId === notice.wakeId && wakes[0]?.body === '⏰ 13:20 check'
        && wakes[1]?.wakeId === info.wakeId
        && coach.diverted === 'coach-note' && pendingDiverted('coach-note', 'OP', divertedRoot).length === 1
        && proxy.refs?.includes('lane:proxy') && rows.length === 1 && rows[0]?.id === proxy.id
        && crown.action === 'post');
    } finally { store.close(); }
  },
}, {
  id: `${ID}-EVENT`,
  title: 'An OP child-run report survives the real msg post and list entry points',
  async run(ctx) {
    const { run, divertedRoot } = mailbox(ctx);
    const report = await run('post', 'child report', '--from', 'OP', '--to', 'OP', '--kind', 'report');
    const rows = await run('list', '--to', 'OP');
    const child = mailbox(ctx, { ELANOUS_PARENT_RUN_ID: 'run-parent' });
    const childInfo = await child.run('post', 'child context', '--from', 'OP', '--to', 'OP', '--kind', 'info');
    const childRows = await child.run('list', '--to', 'OP');
    ctx.recorder.event('elan-comm.observed', { report, rows, childInfo, childRows });
    return check(ctx, 'child report becomes one durable mailbox row',
      report.id === 1 && rows.length === 1 && rows[0]?.id === 1 && rows[0]?.body === 'child report'
      && childInfo.id === 2 && childRows.length === 2
      && pendingDiverted('self-wake', 'OP', divertedRoot).length === 0);
  },
}];
