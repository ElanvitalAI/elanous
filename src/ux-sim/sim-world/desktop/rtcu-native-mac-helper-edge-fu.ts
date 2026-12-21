// Synthetic helper replies enter the production line reader, session admission and apply queue.
// The Swift process tests inject the same edges at the OS boundary on macOS.
import { PassThrough } from 'node:stream';
import { lineHelper, startHandSession } from '../../../../apps/desktop/src/computer-use-engine.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { engineOptions, fakeBackend, replayBrain, settle } from './rtcu-native-input-engine.js';

type Fields = Record<string, unknown>;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-NATIVE-MAC-HELPER-EDGE-FU',
  title: 'Refuse incomplete AX coordinates and Secure Input between watch ticks',
  async run(ctx) {
    const stdout = new PassThrough();
    const x = 1 + Math.floor(ctx.random() * 20);
    const row = { role: 'AXButton', x, y: x, w: 10, h: 10 };
    let reason: string | undefined;
    let pulse = false;
    let secure = false;
    const helper = lineHelper('macos', {
      stdout, kill() {}, on() {},
      stdin: {
        end() { stdout.end(); },
        write(line) {
          const { id, op } = JSON.parse(line);
          let reply: Fields;
          switch (op) {
            case 'bind':
            case 'refresh':
              // Flip after start, inside admission. No poll or stop notification runs.
              if (op === 'refresh' && pulse) secure = true;
              reply = { app: 'fixture', pid: 1, startedAt: 'fixture', windows: [[0, 0, 100, 100]], frontmost: true };
              break;
            case 'watch': reply = { watching: true }; break;
            case 'secure': reply = { secure }; secure = false; break;
            case 'elements': reply = { elements: [row], truncated: !!reason, reason }; break;
            default: reply = { error: 'bad_command' };
          }
          stdout.write(JSON.stringify({ id, ...reply }) + '\n');
        },
      },
    });
    const brain = replayBrain();
    const { backend, applied } = fakeBackend();
    const reasons: unknown[] = [];
    const start = await startHandSession(engineOptions({ helper, backend, brain: brain.link }, {
      mode: 'background', permissions: () => ({ uia: true, input: true }),
      executionGate: () => ({ open: true, reason: 'test universe' }),
      record(kind, data) {
        if (kind === 'hand.ax.incomplete') reasons.push(data.reason);
        if (kind === 'hand.ax.incomplete' || kind === 'hand.command.refused') ctx.recorder.event(kind, data);
      },
    }));
    if (!start.ok) return simWorldFailure(start.reason, 'start');
    brain.play('session.created', { session: 's-replay', brain: 'replay/1' });
    let seq = 0;
    const publish = () => start.session.publishElements(++seq);
    const table = await publish();
    if (!table) return simWorldFailure('Complete table missing', 'initial');
    async function command(id: string, line: string, extra: Fields = {}) {
      const before = brain.ofType('computer.command.results').length;
      brain.play('computer.commands', { cmds: [{ cmd_id: id, line, ...extra }] });
      await settle();
      const data = brain.ofType('computer.command.results')[before]?.data as Fields | undefined;
      const result = (data?.results as Fields[] | undefined)?.[0];
      return result?.cmd_id === id ? result.ok ? 'ok' : result.error : 'missing';
    }
    const click = `click ${x} ${x}`;
    for (const why of ['node-limit', 'deadline', 'ax-timeout']) {
      reason = why;
      if (await publish() !== null || reasons.at(-1) !== why || brain.ofType('ax.elements').length !== 1)
        return simWorldFailure('Incomplete table published or reason lost', why);
      if (await command(why, click) !== 'ax_truncated' ||
          await command(why + '-ref', 'press #1', { element: { table, n: 1 } }) !== 'ax_truncated')
        return simWorldFailure('Coordinate admission stayed open', why);
    }
    reason = undefined;
    if (!await publish()) return simWorldFailure('Complete table missing', 'recovery');
    pulse = true;
    if (await command('pulse', 'type hello') !== 'secure_input_active' || applied.length)
      return simWorldFailure('Secure Input did not block apply', 'secure-input');
    pulse = false;
    if (await command('clear', click) !== 'ok' || applied.join() !== 'clear')
      return simWorldFailure('Expected one clean apply', 'recovery');
    brain.drop();
    return { ok: true };
  },
}];
