import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { DEFAULT_TTL_SECONDS, serializeLease } from '../../../hq/lease.js';
import { join } from 'node:path';
import { registerSeatPaneAddress, wakeRecipient } from '../../../loops/msg-wake.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-WAKE-HUMAN-PANE-OPT-IN',
  title: 'TC mail signals its owner without typing into a human pane',
  async run(ctx) {
    const root = ctx.universeRoot;
    const hq = join(root, '.elanous-hq');
    mkdirSync(hq, { recursive: true });
    const now = Math.floor(Date.now() / 1000);
    writeFileSync(join(hq, 'host'), 'sim-hq\n');
    writeFileSync(join(hq, 'lease.json'), serializeLease({ holder: 'sim-hq', generation: 1, acquiredAt: now, renewedAt: now, ttlSeconds: DEFAULT_TTL_SECONDS }));
    writeFileSync(join(root, 'config.json'), JSON.stringify({ hq: { arbiter: 'local', hostName: 'sim-hq' } }));
    registerSeatPaneAddress({ address: 'TC', paneId: 'els:sim/window/pane', host: 'local', kind: 'els' }, { seatStateRoot: join(root, 'seat-state') });
    const options = { mode: 'spawn' as const, stateRoot: root, configRoot: root, env: { HOME: root, ELANOUS_MSG_WAKE_LIVE: '1' }, allowPaths: [['msg', 'post'], ['msg', 'list']] };
    const post = await simCli(['--config-dir', root, 'msg', 'post', '--from', 'OP', '--to', 'TC', '--kind', 'request', '--ref', 'act:close', '--body', 'probe'], options);
    const list = await simCli(['--config-dir', root, 'msg', 'list', '--to', 'TC'], options);
    let cliSignal = '';
    try { cliSignal = readFileSync(join(root, 'loop-agents', 'tc-super-agent', 'wake.signal'), 'utf8'); } catch { /* absent is a failed observation */ }
    if (cliSignal) unlinkSync(join(root, 'loop-agents', 'tc-super-agent', 'wake.signal'));
    const outcome = await wakeRecipient('TC', 1, { from: 'OP', kind: 'request' }, {
      stateRoot: root, seatStateRoot: root, live: true,
      readRegistry: () => ({ status: 'absent' }),
      listHerdrPanes: () => [{ paneId: 'w1:p1', title: 'eln | TC', cwd: '/x/seats/TC', status: 'idle' }],
      hasOptIn: () => false,
    });
    let signal = '';
    try { signal = readFileSync(join(root, 'loop-agents', 'tc-super-agent', 'wake.signal'), 'utf8'); } catch { /* absent is a failed observation */ }
    const warnings: string[] = [];
    let replyTouches = 0;
    const reply = await wakeRecipient('TC', 1, { from: 'OP', kind: 'reply' }, {
      touchWakeSignal: () => { replyTouches++; }, warn: line => warnings.push(line),
    });
    const failed = await wakeRecipient('TC', 1, { from: 'OP', kind: 'request' }, {
      stateRoot: root, seatStateRoot: root, live: true,
      readRegistry: () => ({ status: 'absent' }),
      listHerdrPanes: () => [{ paneId: 'w1:p1', title: 'eln | TC', cwd: '/x/seats/TC', status: 'idle' }],
      hasOptIn: () => false, touchWakeSignal: () => { throw new Error('disk full'); },
      warn: line => warnings.push(line),
    });
    ctx.recorder.event('mail.tc-wake', { post: post.exitCode, postStderr: post.stderr, list: list.stdout, cliSignal, outcome, signal, reply, replyTouches, failed, warnings });
    if (reply.result !== 'skipped-reply' || reply.reason !== 'kind=reply' || replyTouches !== 0 || failed.result !== 'skipped' || failed.reason !== 'human-pane-no-opt-in' || failed.agentSignal !== 'wake-signal-failed:tc-super-agent:disk full' || !warnings.some(line => line.includes('wake-signal-failed:tc-super-agent:disk full') && line.includes('eln msg list --to TC'))) {
      return { ok: false, reason: 'tc-wake-control-failed', diff: JSON.stringify({ reply, replyTouches, failed, warnings }) };
    }
    if (post.exitCode !== 0 || !post.stderr.includes('human-pane-no-opt-in') || list.exitCode !== 0 || !list.stdout.includes('probe') || !cliSignal.includes('mail') || outcome.result !== 'skipped' || outcome.reason !== 'human-pane-no-opt-in' || outcome.agentSignal !== 'wake-signal:tc-super-agent' || !signal.includes('mail')) {
      return { ok: false, reason: 'tc-wake-not-observed', diff: JSON.stringify({ post, list, outcome, signal }) };
    }
    return { ok: true };
  },
}];
