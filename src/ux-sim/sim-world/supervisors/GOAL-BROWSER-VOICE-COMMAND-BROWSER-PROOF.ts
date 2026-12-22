import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createBrowserVoiceRouter } from '../../../../apps/pwa/src/lib/browser-voice-command.js';
import { parseBrowserWidgetLine } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  { id: 'GOAL-BROWSER-VOICE-COMMAND-BROWSER-PROOF', ignored: [], text: 'Elanous, open the browser' },
  { id: 'BROWSER-VOICE-PARTIAL-ASSISTANT', ignored: [
    { kind: 'partial', text: 'Elanous, open the browser' },
    { kind: 'assistant', text: 'Elanous, open the browser' },
    { kind: 'final', text: '   ' },
  ], text: 'Elanous, open the browser' },
  { id: 'BROWSER-VOICE-AMBIENT-RECOVERY', ignored: [
    { kind: 'final', text: 'open the browser' },
    { kind: 'final', text: 'Elanous, she said open the browser' },
    { kind: 'final', text: 'Elanous, open the browser. Close the window.' },
  ], text: '엘라누스, 브라우저 열어줘' },
] as const;

// Synthetic STT → production chat voice router → real desktop parser and
// BrowserPane. Only the Electron device is fake; no browser action is stubbed.
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(row => ({
  id: row.id,
  title: row.id,
  async run(ctx) {
    const home = join(ctx.universeRoot, row.id);
    mkdirSync(home, { recursive: true });
    const r = rig({ home });
    const wire: string[] = [];
    const route = createBrowserVoiceRouter(line => {
      wire.push(line);
      const request = parseBrowserWidgetLine(line);
      assert.ok(request, 'the shipped desktop parser must accept the voice transport');
      r.pane.widgetRequest(request);
    });
    try {
      for (const event of row.ignored) {
        assert.equal(route(event, true).kind, 'ignored');
        assert.equal(wire.length, 0);
        assert.equal(r.pane.isOpen(), false);
      }
      assert.deepEqual(route({ kind: 'final', text: row.text }, true), { kind: 'browser' });
      assert.deepEqual(wire, ['elanous-browser-widget {"kind":"expand"}']);
      assert.equal(r.pane.isOpen(), true);
      assert.equal(r.logs.filter(line => line.includes('browser widget →')).length, 1);
      // A non-browser command and a non-desktop client retain the chat route.
      assert.deepEqual(route({ kind: 'final', text: 'Elanous, show my tasks' }, true),
        { kind: 'command', text: 'show my tasks' });
      assert.deepEqual(route({ kind: 'final', text: 'Elanous, open the browser' }, false),
        { kind: 'command', text: 'open the browser' });
      assert.equal(wire.length, 1);
      ctx.recorder.event('voice.browser', { verb: 'expand', commands: wire.length, open: r.pane.isOpen() });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally { r.pane.hide(); r.pane.stopBridge(); }
  },
}));
