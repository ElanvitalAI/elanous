import { runSeatProvider } from '../../../cli/seat-control-cli.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELS-SEAT-MODEL-AGY',
    title: 'ELS seat model rejects agy with invalid-provider-or-model',
    async run(ctx) {
      const root = ctx.universeRoot;
      const cli = await simCli(['side', 'seat', 'model', 'TC', 'agy'], {
        mode: 'spawn', allowPaths: [['side', 'seat', 'model']], stateRoot: root, configRoot: root, cwd: root,
      });
      ctx.recorder.event('els.seat.model', { exitCode: cli.exitCode, stdout: cli.stdout });
      const reply = JSON.parse(cli.stdout);
      if (cli.exitCode !== 1 || reply.status !== 'denied' || reply.reason !== 'invalid-provider-or-model') {
        return simWorldFailure(`Unexpected agy response (exit ${cli.exitCode}): ${cli.stdout}`);
      }

      // Give both providers the same authorized sender and live tab to isolate validation from seat discovery.
      const sent: string[] = [];
      const deps: Parameters<typeof runSeatProvider>[3] = {
        sender: () => 'GUARDIAN',
        rows: () => [{ id: 'tui:1', kind: 'tui', seat: 'TC', alive: true, sessionId: 's1', workdir: root }],
        send: async (_id, _action, payload) => {
          sent.push(payload.provider);
          return { status: 'success', reason: 'applied-next-turn' };
        },
      };
      const denied = await runSeatProvider('TC', 'agy', 'mock-model', deps);
      const valid = await runSeatProvider('TC', 'openrouter', 'mock-model', deps);
      ctx.recorder.event('seat.provider', { denied, valid, sent });
      ctx.recorder.event('simkit.metric', { sends: sent.length });
      if (denied.status !== 'denied' || denied.reason !== 'invalid-provider-or-model' ||
          valid.status !== 'success' || sent.length !== 1 || sent[0] !== 'openrouter') {
        return simWorldFailure(JSON.stringify({ denied, valid, sent }));
      }
      return { ok: true };
    },
  },
];
