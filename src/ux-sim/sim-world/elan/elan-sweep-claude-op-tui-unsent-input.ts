import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mockSeatPtySequence } from '../../mock-seat-pty-sequence.js';
import { emptySweepState, ledgerPaths, readRows } from '../../elan-sim/sweep/findings.js';
import { loadSweepPolicy } from '../../elan-sim/sweep/policy.js';
import { recordSweep, sweepTui } from '../../elan-sim/sweep/sweep.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SWEEP-CLAUDE-OP-TUI-UNSENT-INPUT-C1',
  title: 'CLAUDE-OP submitted input is not recorded as unsent',
  async run(ctx) {
    const policy = loadSweepPolicy();
    const now = new Date('2026-12-13T00:39:00Z');
    const message = '새롭게 구독을 시작하였으니 일단 풍부하게 쓰고 있어주세요';
    const reply = '[fake-llm] 답했습니다';
    const root = join(ctx.universeRoot, 'tui');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [resolve('bin/elanous.mjs'), '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root,
      rows: 24, cols: 100, // source: src/tui/entry-queue-wake.test.ts
      env: {
        ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
        ELANOUS_TEST_FAKE_LLM_RESPONSE: reply,
        ELANOUS_TEST_FAKE_LLM_DELAY_MS: '6000', // source: src/ux-sim/next-tui-seat-scenarios.ts
        ELANOUS_TEST_FAKE_LLM_DELAY_WHEN: '천천히',
      },
      ready: { label: 'boot', until: s => s.includes('❯ ') && /Enter (전송|send)/.test(s) },
      steps: [
        { label: 'queued', chunks: ['첫 질문 천천히', '\r', message, '\r'], gapMs: 300, until: s => /(대기 1|1 queued|1 steer pending)/.test(s) }, // source: src/ux-sim/next-tui-seat-scenarios.ts
        { label: 'submitted', until: s => s.split(reply).length - 1 === 2 && s.includes('❯ ') && !/(대기 [1-9]|[1-9]+ (?:queued|steer pending))/.test(s), timeoutMs: 60_000 }, // source: src/ux-sim/next-tui-seat-scenarios.ts
      ],
    });
    const frame = run.frames.find(item => item.label === 'submitted')?.screen;
    const composer = frame?.split('\n').filter(line => line.startsWith('❯')).at(-1);
    if (run.exitCode !== 0 || !frame || composer === undefined) return simWorldFailure('submitted composer was not observed', JSON.stringify({ exitCode: run.exitCode, composer }));
    if (!frame.includes(message)) return simWorldFailure('submitted message was not observed in the conversation', `message: ${JSON.stringify(message)}`);
    ctx.recorder.event('recurrence', { message, composer, submissionMeasured: true });
    if (composer.trim() !== '❯') return simWorldFailure('expected an empty composer after submission', `observed ${JSON.stringify(composer)}`);
    const port = {
      ls: () => ({ panes: [{ pane: 'p2b6add67', seat: 'CLAUDE-OP', state: 'IDLE' }] }),
      read: () => frame,
    };
    const layer = sweepTui(policy, { port, prev: emptySweepState(), actionless: new Set(), now });
    if (layer.status !== 'ok') return simWorldFailure('pane unreadable', `tui status: ${layer.status}`);
    recordSweep([layer], policy, { stateRoot: ctx.universeRoot, map: null, now, ports: { board: null, mail: null } });
    const matching = readRows(ledgerPaths(ctx.universeRoot, policy).findings).filter(row => row.key === 'CLAUDE-OP|tui-unsent-input');
    ctx.recorder.event('patrol', { rows: matching.length, evidence: matching.map(row => row.evidence) });
    return matching.length === 0 ? { ok: true } : simWorldFailure(`expected 0 CLAUDE-OP|tui-unsent-input rows; got ${matching.length}`, `patrol evidence: ${JSON.stringify(matching.map(row => row.evidence))}`);
  },
}];
