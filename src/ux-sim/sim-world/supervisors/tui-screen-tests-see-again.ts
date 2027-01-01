import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mockSeatPtySequence } from '../../mock-seat-pty-sequence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const screenTestFiles = [
  'src/tui/blocked-banner-stale-pty.test.ts',
  'src/tui/capsule-done-knock-scope-pty.test.ts',
  'src/tui/chat/footer-24-rows-pty.test.ts',
  'src/tui/chat/status-line-pty.test.ts',
  'src/tui/chat/statusline-bottom-pty.test.ts',
  'src/tui/chat/task-pin-rows-pty.test.ts',
  'src/tui/chat/turn-progress-capsule-pty.test.ts',
  'src/tui/classic-ready-entry-pty.test.ts',
  'src/tui/context-lifetime-soak-pty.test.ts',
  'src/tui/entry-agent-parallel-pty.test.ts',
  'src/tui/entry-boundary-pty.test.ts',
  'src/tui/entry-busy-mail-next-request-pty.test.ts',
  'src/tui/entry-busy-prompt-fast-pty.test.ts',
  'src/tui/entry-c4-turn-event-bus-pty.test.ts',
  'src/tui/entry-compact-chrome-pty.test.ts',
  'src/tui/entry-composer-multiline-pty.test.ts',
  'src/tui/entry-ctrl-c-clear-picker-pty.test.ts',
  'src/tui/entry-ctrl-c-disarm-hint-pty.test.ts',
  'src/tui/entry-directive-unregistered-input-pty.test.ts',
  'src/tui/entry-error-ux-pty.test.ts',
  'src/tui/entry-footer-breathing-room-pty.test.ts',
  'src/tui/entry-goalpin5-events-pty.test.ts',
  'src/tui/entry-graph-progress-pty.test.ts',
  'src/tui/entry-harness-ask-user-pty.test.ts',
  'src/tui/entry-human-quit-pty.test.ts',
  'src/tui/entry-input-edit-pty.test.ts',
  'src/tui/entry-input-history-pty.test.ts',
  'src/tui/entry-input-line-repaint-pty.test.ts',
  'src/tui/entry-input-status-separator-pty.test.ts',
  'src/tui/entry-jud-firstpaint-mouse-pty.test.ts',
  'src/tui/entry-long-turn-pty.test.ts',
  'src/tui/entry-message-block-mouse-pty.test.ts',
  'src/tui/entry-message-source-pty.test.ts',
  'src/tui/entry-notice-person-first-pty.test.ts',
  'src/tui/entry-now-latency-pty.test.ts',
  'src/tui/entry-paste-queue-pty.test.ts',
  'src/tui/entry-queue-controls-pty.test.ts',
  'src/tui/entry-queue-wait-count-pty.test.ts',
  'src/tui/entry-queue-wait-display-pty.test.ts',
  'src/tui/entry-queue-wait-wake-pty.test.ts',
  'src/tui/entry-scroll-pty.test.ts',
  'src/tui/entry-scrollback-jud5682-pty.test.ts',
  'src/tui/entry-scrollback-machine-pty.test.ts',
  'src/tui/entry-seat-plan-notice-pty.test.ts',
  'src/tui/entry-session-root-child-pty.test.ts',
  'src/tui/entry-shell-approval-pty.test.ts',
  'src/tui/entry-side-new-picker-pty.test.ts',
  'src/tui/entry-sidetab-shell-history-pty.test.ts',
  'src/tui/entry-slash-during-turn-pty.test.ts',
  'src/tui/entry-slash-residue-pty.test.ts',
  'src/tui/entry-steer-echo-pty.test.ts',
  'src/tui/entry-steer-pty.test.ts',
  'src/tui/entry-stream-fps-cap-pty.test.ts',
  'src/tui/entry-stream-frame-pty.test.ts',
  'src/tui/entry-tool-flow-pty.test.ts',
  'src/tui/entry-tool-ux-pty.test.ts',
  'src/tui/entry-turn-retry-pty.test.ts',
  'src/tui/entry-update-plan-pty.test.ts',
  'src/tui/goal-clear-entry-pty.test.ts',
  'src/tui/o1-parent-next-tui-pty.test.ts',
  'src/tui/sidetab/els-sidetab-pty.test.ts',
  'src/tui/single-turn-screen-pty.test.ts',
] as const;

const expectedScreenTestFiles = 62;
const mutationReason = 'answer-blocking mutation: assistant text is absent from the real terminal screen';

function runPtyInventory(root: string): { readonly files: string[]; readonly count: number; readonly output: string } {
  const output = execFileSync('git', ['ls-files', '--', 'src/tui/*-pty.test.ts', 'src/tui/**/*.test.ts'], { cwd: root, encoding: 'utf8' });
  const files = output.split('\n').filter((file) => file.endsWith('-pty.test.ts')).sort();
  return { files, count: files.length, output };
}

async function runTurn(root: string, response: string, checkoutRoot = resolve(import.meta.dir, '../../../..')) {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
  return mockSeatPtySequence({
    executable: process.execPath,
    args: [join(checkoutRoot, 'bin/elanous.mjs'), '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
    root,
    env: {
      ELANOUS_SESSION_ROOT: join(root, 'sessions'),
      ELANOUS_TEST_FAKE_LLM: '1',
      ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
      ELANOUS_TEST_FAKE_LLM_RESPONSE: response,
    },
    ready: { label: 'ready', until: 'Ctrl+Q quit', timeoutMs: 30_000 },
    steps: [{ label: 'response', text: 'Sim screen single turn request', until: response, timeoutMs: 30_000 }],
    exitTimeoutMs: 20_000,
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TUI-SCREEN-TESTS-SEE-AGAIN',
  title: 'The real terminal accounts for screen tests and rejects an answer-blocking change',
  async run(ctx) {
    const root = ctx.universeRoot;
    const inventory = runPtyInventory(resolve(import.meta.dir, '../../../..'));
    const inventoryMatches = inventory.count === expectedScreenTestFiles
      && inventory.files.length === screenTestFiles.length
      && inventory.files.every((file, index) => file === screenTestFiles[index]);
    ctx.recorder.event('screen-test-inventory', {
      expectedCount: expectedScreenTestFiles,
      observedCount: inventory.count,
      expectedFiles: screenTestFiles,
      observedFiles: inventory.files,
      matches: inventoryMatches,
    });
    if (!inventoryMatches) return simWorldFailure(
      `screen-test inventory expected ${expectedScreenTestFiles} exact PTY files; observed ${inventory.count}: ${inventory.files.join(', ')}`,
      'screen-test inventory is incomplete or changed',
    );

    const response = 'SIM-SCREEN-REPLY-8294';
    const run = await runTurn(root, response);
    const screen = run.frames[1]?.screen ?? '';
    const requestVisible = screen.includes('Sim screen single turn request');
    const responseVisible = screen.includes(response);
    const cleanExit = run.exitCode === 0;
    ctx.recorder.event('single-turn-screen', {
      exitCode: run.exitCode,
      requestVisible,
      responseVisible,
      expectedResponse: response,
      observedScreen: screen,
    });
    if (!requestVisible) return simWorldFailure('submitted request expected on the real terminal screen; observed it missing', screen);
    if (!responseVisible) return simWorldFailure(`expected ${response} on the real terminal screen; observed it missing`, screen);
    if (!cleanExit) return simWorldFailure(`terminal expected clean exit code 0; observed ${run.exitCode}`, screen);

    // Mutation proof: remove the product line that keeps the answer visible, run the same real entry, and require red.
    // The scene changes only the isolated checkout copy, never this checkout or the shipped product.
    const mutatedRoot = join(root, 'mutation');
    const checkoutRoot = resolve(import.meta.dir, '../../../..');
    const mutatedSource = join(checkoutRoot, 'src/tui/entry.ts');
    const original = readFileSync(mutatedSource, 'utf8');
    const previewLine = "streamPreview = { sessionId: turnSessionId, text: preview, assistantText: source === 'assistant-text' };";
    const historyLine = 'nextTuiPublicHistory(source, busy && since !== undefined ? { since } : busy).map(';
    if (!original.includes(previewLine) || !original.includes(historyLine)) return simWorldFailure('mutation expected preview and history product lines', original);
    mkdirSync(mutatedRoot, { recursive: true });
    cpSync(checkoutRoot, mutatedRoot, { recursive: true });
    const mutatedEntry = join(mutatedRoot, 'src/tui/entry.ts');
    writeFileSync(mutatedEntry, original
      .replace(previewLine, previewLine.replace("source === 'assistant-text'", 'false'))
      .replace(historyLine, historyLine.replace('.map(', ".filter((message) => message.role !== 'assistant').map(")));
    let mutationFailed = false;
    let mutationObserved = '';
    try {
      const mutated = await runTurn(join(root, 'mutation-state'), response, mutatedRoot);
      mutationObserved = mutated.frames[1]?.screen ?? '';
      mutationFailed = !mutationObserved.includes(response);
    } catch (error) {
      mutationObserved = String(error);
      const expectedTimeout = `N03 timed out waiting for «response» (${response})\n`;
      const screenStart = mutationObserved.indexOf(expectedTimeout);
      if (screenStart < 0) return simWorldFailure('mutation run failed before the expected response-screen timeout', mutationObserved);
      const mutatedScreen = mutationObserved.slice(screenStart + expectedTimeout.length);
      mutationFailed = mutatedScreen.includes('Sim screen single turn request') && !mutatedScreen.includes(response);
    }
    ctx.recorder.event('answer-blocking-mutation', {
      expected: 'single-turn scene fails because assistant response is absent from the screen',
      observed: mutationFailed ? 'red: assistant response absent from terminal screen' : 'green: response still visible',
      response,
    });
    if (!mutationFailed) return simWorldFailure(`mutation expected ${mutationReason}; observed assistant response remained visible`, mutationObserved);
    return { ok: true };
  },
}];
