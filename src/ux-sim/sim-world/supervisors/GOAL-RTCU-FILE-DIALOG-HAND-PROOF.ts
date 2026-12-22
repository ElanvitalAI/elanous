import assert from 'node:assert/strict';
import { startHandSession, type HandElement, type HandPlatform } from '../../../../apps/desktop/src/computer-use-engine.js';
import { engineOptions, fakeHand, replayBrain } from '../desktop/rtcu-native-input-engine.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Synthetic OS events at the real startHandSession → selectFile entry. The fake OS requires the
// platform-specific gesture, replacement of the previous filename, and explicit Open confirmation.
export async function fileDialogProof(platform: HandPlatform, edge = '') {
  const mac = platform === 'macos';
  const file = mac ? '/fixtures/report one.txt' : 'C:\\fixtures\\report one.txt';
  const hand = fakeHand([0, 0, 640, 480]);
  const brain = replayBrain();
  const calls: string[] = [];
  const events: unknown[] = [];
  let dialog = true, location = !mac, focused = false, replace = false;
  let value = 'previous.txt', selected = '';
  const element = (role: string, title: string, y: number, extra = {}): HandElement =>
    ({ role, title, x: 10, y, w: 100, h: 20, enabled: true, ...extra });
  const rows = (): HandElement[] => !dialog ? [element(mac ? 'AXWindow' : 'window', 'Document', 0)] : [
    element(mac ? 'AXSheet' : 'window', 'Open', 0),
    element(mac ? 'AXButton' : 'button', 'Open', 80),
    ...(location ? [element(mac ? 'AXTextField' : 'edit', mac ? '' : 'File name:', 40, { value })] : []),
    ...(edge === 'ambiguous' ? [element(mac ? 'AXButton' : 'button', 'Open', 110)] : []),
  ];
  const started = await startHandSession(engineOptions({
    helper: { ...hand.helper, platform, elements: async () => rows() }, brain: brain.link,
    backend: { name: 'synthetic-os-dialog', async apply(cmd, signal) {
      assert.equal(signal.aborted, false);
      const line = String(cmd.line);
      calls.push(line);
      if (edge === 'input-failed') return { ok: false };
      if (line === 'hotkey cmd+shift+g' && mac) location = true;
      else if (line === 'click 60 50' && location) focused = true;
      else if (line === (mac ? 'hotkey cmd+a' : 'hotkey ctrl+a') && focused) replace = true;
      else if (line.startsWith('type ') && focused) {
        if (edge !== 'wrong-value') value = (replace ? '' : value) + line.slice(5);
        if (edge === 'stop') hand.press('escape-twice');
      } else if (line === 'key enter' && mac && value === file) location = false;
      else if (line === 'click 60 90' && value === file && (!mac || !location)) {
        if (edge !== 'missing-file') { selected = value; dialog = false; }
      } else return { ok: false, error: 'unexpected input' };
      return { ok: true };
    }, async release() { return []; } },
  }, {
    mode: edge === 'dry-run' ? 'dry-run' : 'drive', permissions: () => ({ uia: true, input: true }),
    executionGate: () => ({ open: true, reason: 'synthetic OS' }), record: (kind, data) => events.push({ kind, data }),
  }));
  assert.ok(started.ok);
  try {
    const result = await started.session.selectFile(edge === 'relative' ? 'report.txt' : file);
    if (edge) {
      assert.equal(result.ok, false, edge);
      assert.equal(selected, '', edge);
      if (['ambiguous', 'dry-run', 'relative'].includes(edge)) assert.deepEqual(calls, []);
      if (['wrong-value', 'stop', 'input-failed'].includes(edge)) assert.ok(!calls.includes('click 60 90'));
    } else {
      assert.equal(result.ok, true);
      assert.equal(selected, file);
      assert.equal(dialog, false);
      assert.deepEqual(calls, [
        ...(mac ? ['hotkey cmd+shift+g'] : []), 'click 60 50', mac ? 'hotkey cmd+a' : 'hotkey ctrl+a',
        `type ${file}`, ...(mac ? ['key enter'] : []), 'click 60 90',
      ]);
      assert.ok(events.some(e => JSON.stringify(e).includes('hand.file-dialog')));
      assert.ok(!JSON.stringify(events).includes(file));
    }
  } finally { await started.session.stop('tray'); brain.drop(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-FILE-DIALOG-HAND-PROOF', title: 'Select one file in each native Mac and Windows Open dialog',
  async run(ctx) {
    try {
      for (const os of ['macos', 'windows'] as const) {
        for (const edge of ['', 'ambiguous', 'dry-run', 'relative', 'wrong-value', 'stop', 'input-failed', 'missing-file'])
          await fileDialogProof(os, edge);
        ctx.recorder.event('file-dialog.selected', { os, selections: 1, synthetic: true });
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'Native file selection failed'); }
  },
}];
