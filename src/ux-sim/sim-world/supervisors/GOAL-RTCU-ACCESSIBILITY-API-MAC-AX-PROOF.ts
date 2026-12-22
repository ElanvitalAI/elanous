// Synthetic native replies enter the real line protocol, publication and command admission.
// Process lifecycle edges are n/a: this slice creates no process and changes no lifecycle code.
import { PassThrough } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import { lineHelper, startHandSession } from '../../../../apps/desktop/src/computer-use-engine.js';
import { engineOptions, fakeBackend, replayBrain, settle } from '../desktop/rtcu-native-input-engine.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Fields = Record<string, unknown>;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-ACCESSIBILITY-API-MAC-AX-PROOF',
  title: 'Mac AX stage 1: validate snapshots, refuse unsafe coordinates, recover on a complete read',
  async run(ctx) {
    const stdout = new PassThrough();
    const x = 1 + Math.floor(ctx.random() * 20);
    const valid = { role: 'AXButton', title: 'Save', x, y: x, w: 10, h: 10 };
    let rows: unknown = [valid];
    const helper = lineHelper('macos', {
      stdout, kill() {}, on() {},
      stdin: {
        end() { stdout.end(); },
        write(line) {
          const { id, op } = JSON.parse(line);
          const replies: Record<string, Fields> = {
            bind: { app: 'fixture', pid: 1, startedAt: 'fixture', windows: [[0, 0, 100, 100]], frontmost: true },
            refresh: { app: 'fixture', pid: 1, startedAt: 'fixture', windows: [[0, 0, 100, 100]], frontmost: true },
            watch: { watching: true }, secure: { secure: false }, elements: { elements: rows },
          };
          stdout.write(JSON.stringify({ id, ...replies[op] }) + '\n');
        },
      },
    });
    const brain = replayBrain();
    const { backend, applied } = fakeBackend();
    const reasons: unknown[] = [];
    const started = await startHandSession(engineOptions({ helper, backend, brain: brain.link }, {
      mode: 'background', permissions: () => ({ uia: true, input: true }),
      executionGate: () => ({ open: true, reason: 'test universe' }),
      record(kind, data) {
        if (kind === 'hand.ax.incomplete') reasons.push(data.reason);
        ctx.recorder.event(kind, data);
      },
    }));
    if (!started.ok) return simWorldFailure(started.reason, 'start');
    try {
      brain.play('session.created', { session: 's-replay', brain: 'replay/1' });
      const session = started.session;
      const first = await session.publishElements(1);
      if (!first) return simWorldFailure('Initial snapshot missing', 'initial');
      const malformed = [null, [], { ...valid, role: '' }, { ...valid, x: '10' },
        { ...valid, y: null }, { ...valid, w: -1 }, { ...valid, h: 0.1 },
        { ...valid, x: Number.MAX_VALUE }, { ...valid, title: {} },
        { ...valid, value: 42 }, { ...valid, secure: 'false' }, { ...valid, enabled: 1 }];
      let sequence = 1;
      for (const row of malformed) {
        rows = [valid, row];
        if (await session.publishElements(++sequence) !== null || reasons.at(-1) !== 'invalid_elements')
          return simWorldFailure('Malformed snapshot accepted', 'invalid-snapshot');
        brain.play('computer.commands', { cmds: [{ cmd_id: 'bad-' + sequence, line: `click ${x} ${x}` }] });
        await settle();
        const result = brain.ofType('computer.command.results').at(-1)?.data as Fields;
        if ((result?.results as Fields[])?.[0]?.error !== 'ax_truncated' || applied.length)
          return simWorldFailure('Malformed snapshot allowed input', 'admission');
      }
      if (brain.ofType('ax.elements').length !== 1) return simWorldFailure('Partial table leaked', 'publication');
      rows = [{ ...valid, n: 99, privateExtension: 'hidden' },
        { ...valid, role: 'AXSecureTextField', value: 'secret' }];
      const recovered = await session.publishElements(++sequence);
      const publication = brain.ofType('ax.elements').at(-1)?.data as Fields;
      if (!recovered || !isDeepStrictEqual(publication?.elements, [{ n: 1, ...valid }]))
        return simWorldFailure('Unsafe fields escaped normalization', 'normalization');
      brain.play('computer.commands', { cmds: [{ cmd_id: 'recovered', line: `click ${x} ${x}` }] });
      await settle();
      if (applied.join() !== 'recovered') return simWorldFailure('Complete read did not restore admission', 'recovery');
      return { ok: true };
    } finally {
      brain.drop();
      await helper.dispose();
    }
  },
}];
