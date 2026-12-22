// RTCU-ACCESSIBILITY-API-MAC-AX — Mac AX API phase 1: validate snapshots, refuse unsafe coordinates, dry-run on unexpected screen
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import { lineHelper, startHandSession } from '../../../../apps/desktop/src/computer-use-engine.js';
import { engineOptions, fakeBackend, replayBrain, settle } from '../desktop/rtcu-native-input-engine.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Fields = Record<string, unknown>;

function makeFakeMacHelper(getRows: () => unknown) {
  const stdout = new PassThrough();
  const helper = lineHelper('macos', {
    stdout,
    kill() {},
    on() {},
    stdin: {
      end() { stdout.end(); },
      write(line) {
        const { id, op } = JSON.parse(line);
        const replies: Record<string, Fields> = {
          bind: { app: 'fixture', pid: 1, startedAt: 'fixture', windows: [[0, 0, 100, 100]], frontmost: true },
          refresh: { app: 'fixture', pid: 1, startedAt: 'fixture', windows: [[0, 0, 100, 100]], frontmost: true },
          watch: { watching: true },
          secure: { secure: false },
          elements: { elements: getRows() },
        };
        stdout.write(JSON.stringify({ id, ...replies[op] }) + '\n');
      },
    },
  });
  return helper;
}

export function macAXScenario(makeBrain = replayBrain): SimWorldScenario {
  return {
    id: 'RTCU-ACCESSIBILITY-API-MAC-AX',
    title: 'Mac AX API phase 1: validate snapshots, refuse unsafe coordinates, dry-run on unexpected screen',
    async run(ctx) {
      const x = 1 + Math.floor(ctx.random() * 20);
      const valid = { role: 'AXButton', title: 'Save', x, y: x, w: 10, h: 10 };
      let rows: unknown = [valid];

      let helper = makeFakeMacHelper(() => rows);
      let brain = makeBrain();
      const { backend, applied } = fakeBackend();
      const reasons: unknown[] = [];
      const refusedIds: string[] = [];

      const start = () => startHandSession(engineOptions({ helper, backend, brain: brain.link }, {
        mode: 'background',
        permissions: () => ({ uia: true, input: true }),
        executionGate: () => ({ open: true, reason: 'test universe' }),
        record(kind, data) {
          if (kind === 'hand.ax.incomplete') reasons.push(data.reason);
          ctx.recorder.event(kind, data);
        },
      }));
      let started = await start();
      if (!started.ok) return simWorldFailure(started.reason, 'start');

      try {
        brain.play('session.created', { session: 's-ax-1', brain: 'replay/1' });
        let session = started.session;
        let priorPublications = 0;
        const initial = await session.publishElements(1);
        if (!initial) return simWorldFailure('Initial snapshot missing', 'initial');

        const malformed: unknown[] = [
          null,
          [],
          { ...valid, role: '' },
          { ...valid, x: '10' },
          { ...valid, y: null },
          { ...valid, w: -1 },
          { ...valid, h: 0.1 },
          { ...valid, x: Number.MAX_VALUE },
          { ...valid, title: {} },
          { ...valid, value: 42 },
          { ...valid, secure: 'false' },
          { ...valid, enabled: 1 },
        ];
        let sequence = 1;
        for (const badRow of malformed) {
          rows = [valid, badRow];
          if (await session.publishElements(++sequence) !== null || reasons.at(-1) !== 'invalid_elements') {
            return simWorldFailure('Malformed snapshot accepted', 'invalid-snapshot');
          }
          const cmdId = 'bad-' + sequence;
          const before = brain.ofType('computer.command.results').length;
          brain.play('computer.commands', { cmds: [{ cmd_id: cmdId, line: `click ${x} ${x}` }] });
          await settle();
          const fresh = brain.ofType('computer.command.results').slice(before);
          const results = (fresh[0]?.data as Fields | undefined)?.results as Fields[] | undefined;
          if (fresh.length !== 1 || results?.length !== 1 || results[0]?.cmd_id !== cmdId ||
              results[0]?.ok !== false || results[0]?.error !== 'ax_truncated' || applied.length !== 0) {
            return simWorldFailure(`${cmdId}: expected one fresh ax_truncated refusal; got ${JSON.stringify(fresh)}`, 'admission');
          }
          refusedIds.push(cmdId);
          ctx.recorder.event('mac-ax.refused', { cmd_id: cmdId, error: results[0].error });
          // Restart at an acknowledged boundary: retain receipts, replace the closed session,
          // then continue the remaining snapshots without replaying completed commands.
          if (refusedIds.length === malformed.length / 2) {
            priorPublications += brain.ofType('ax.elements').length;
            brain.drop();
            await helper.dispose();
            helper = makeFakeMacHelper(() => rows);
            brain = makeBrain();
            started = await start();
            if (!started.ok) return simWorldFailure(started.reason, 'restart');
            session = started.session;
            brain.play('session.created', { session: 's-ax-restarted', brain: 'replay/1' });
            await settle();
            if (brain.ofType('computer.command.results').length || applied.length) {
              return simWorldFailure('Restart replayed completed work', 'restart');
            }
            ctx.recorder.event('mac-ax.restarted', { completed: [...refusedIds] });
          }
        }
        if (priorPublications + brain.ofType('ax.elements').length !== 1) {
          return simWorldFailure('Partial table leaked', 'publication');
        }

        rows = [
          { ...valid, n: 99, privateExtension: 'hidden' },
          { ...valid, role: 'AXSecureTextField', value: 'secret' },
        ];
        const recovered = await session.publishElements(++sequence);
        const publication = brain.ofType('ax.elements').at(-1)?.data as Fields;
        const expectedElements = [
          { n: 1, role: 'AXButton', title: 'Save', x, y: x, w: 10, h: 10 },
        ];
        if (!recovered || !isDeepStrictEqual(publication?.elements, expectedElements)) {
          return simWorldFailure('Unsafe fields escaped normalization', 'normalization');
        }
        brain.play('computer.commands', { cmds: [{ cmd_id: 'recovered', line: `click ${x} ${x}` }] });
        await settle();
        if (applied.join() !== 'recovered') {
          return simWorldFailure('Complete read did not restore admission', 'recovery');
        }
      } finally {
        brain.drop();
        await helper.dispose();
      }

      // Unexpected screen / dry-run safety: plan only, 0 execution.
      rows = [valid];
      const dryHelper = makeFakeMacHelper(() => rows);
      const dryBrain = replayBrain();
      const { backend: dryBackend, applied: dryApplied } = fakeBackend();
      const dryStarted = await startHandSession(engineOptions({ helper: dryHelper, backend: dryBackend, brain: dryBrain.link }, {
        mode: 'dry-run',
        permissions: () => ({ uia: true, input: true }),
        record(kind, data) { ctx.recorder.event(kind, data); },
      }));
      if (!dryStarted.ok) return simWorldFailure(dryStarted.reason, 'dry-run-start');

      try {
        dryBrain.play('session.created', { session: 's-ax-dry', brain: 'replay/1' });
        await dryStarted.session.publishElements(1);
        dryBrain.play('computer.commands', {
          cmds: [
            { cmd_id: 'dry-plan', line: `click ${x} ${x}` },
            { cmd_id: 'dry-off', line: 'click 500 500' },
          ],
        });
        await settle();
        const dryResults = (dryBrain.ofType('computer.command.results').at(-1)?.data as Fields)?.results as Fields[] | undefined;
        const planRow = dryResults?.[0];
        const offRow = dryResults?.[1];
        const planOk = planRow?.ok === true && (planRow?.observed as Fields)?.via === 'dry-run';
        const offRefused = offRow?.ok === false && offRow?.error === 'off_target_window';
        if (!planOk || !offRefused || dryApplied.length !== 0) {
          return simWorldFailure('Dry-run plan or off-window refusal failed', 'dry-run');
        }

        const tracePath = join(ctx.universeRoot, 'mac-ax-phase1-trace.json');
        const summary = {
          malformedRejected: reasons.length,
          refusedIds,
          malformedReason: reasons.at(-1),
          recoveredApplied: applied.length,
          dryRunApplied: dryApplied.length,
          dryRunVia: (planRow?.observed as Fields)?.via,
          offWindowError: offRow?.error,
        };
        await writeFile(tracePath, JSON.stringify(summary));
        const actual = await readFile(tracePath, 'utf8');
        const expected = JSON.stringify({
          malformedRejected: 12,
          refusedIds: Array.from({ length: 12 }, (_, i) => 'bad-' + (i + 2)),
          malformedReason: 'invalid_elements',
          recoveredApplied: 1,
          dryRunApplied: 0,
          dryRunVia: 'dry-run',
          offWindowError: 'off_target_window',
        });
        if (actual !== expected) {
          return simWorldFailure(`Trace mismatch: got ${actual}, want ${expected}`, 'trace');
        }
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 15, costUsd: 0, timeMs: 1 });
        ctx.recorder.event('mac-ax.phase1', summary);
        return { ok: true };
      } finally {
        dryBrain.drop();
        await dryHelper.dispose();
      }
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [macAXScenario()];
