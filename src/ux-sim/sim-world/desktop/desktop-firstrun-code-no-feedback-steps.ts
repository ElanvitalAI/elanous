// DESKTOP-FIRSTRUN-CODE-NO-FEEDBACK — the scene's checks after a code (result card · row · Codex settings) and after [Continue] (connected ·
// Codex practice opened). Split out of desktop-firstrun-code-no-feedback.ts so each file stays short; the scene calls both per mode.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AiListView } from '../../../../apps/desktop/src/first-run-setup.js';

export type CodeMode = 'list-blind' | 'list-other' | 'list-fails' | 'list-stuck' | 'practice' | 'refused' | 'offline' | 'redeem-offline' | 'race';

/** After the code was answered: refused/offline → the reason and a free row · otherwise ✓ row ⊕ one result card ⊕ the next step. */
export function assertAfterCode(o: { mode: CodeMode; al: AiListView; $: (id: string) => HTMLElement; codexHome: string; token: string }): void {
  const { mode, al, $, codexHome } = o;
  const TOKEN = o.token;
  if (mode === 'refused' || mode === 'offline' || mode === 'redeem-offline') {
    assert.equal(al.code.connected, false);
    if (mode === 'refused') assert.equal($('ai-error').textContent, 'This code is not valid.');
    else assert.ok(($('ai-error').textContent ?? '').length > 0, 'offline: a reason is shown');
    assert.equal(($('ai-code-apply') as HTMLButtonElement).disabled, false, 'the row is free again (retry)');
    assert.equal($('ai-code-result').hidden, true);
  } else {
    assert.equal(al.code.connected, true, 'the applied code is a connection');
    assert.match(al.code.where, /^Sample Class applied · until /, 'the code row shows the redeem\'s line, whatever the read back said');
    assert.equal($('ai-code-where').textContent, `✓ ${al.code.where}`);
    assert.equal(al.continueTo, 'ready');
    assert.equal($('ai-code-form').hidden, true, 'no second entry of the same code');
    assert.equal($('ai-code-status').hidden, true);
    assert.equal($('ai-code-result').hidden, false, 'one result card');
    assert.match($('ai-code-result-what').textContent!, /^Sample Class · until \S/);
    assert.equal($('ai-code-result-next').textContent, mode === 'practice' ? 'Continue → practice in Codex (the Codex app opens)' : 'Press Continue to finish');
    assert.equal($('ai-continue').textContent, mode === 'practice' ? 'Continue to Codex practice' : 'Continue');
    assert.equal(($('ai-continue') as HTMLButtonElement).disabled, false);
    assert.equal($('ai-options-box').hidden, true, 'no «No AI yet?» under an applied code');
    assert.equal($('ai-error').hidden, true);
    assert.equal($('ai-code-offer').hidden, true, 'the preview card gave way to the result');
  }
  if (mode === 'practice') {
    const config = readFileSync(join(codexHome, 'config.toml'), 'utf8');
    assert.ok(config.includes('elanous-class-relay') && config.includes('their-model'), 'the class provider is in Codex · the person\'s settings kept');
    assert.ok(!config.includes(TOKEN));
  }
}

/** After [Continue]: connected (not «No AI yet») · a practice code opened Codex with the same opener as [Open Codex] · others did not. */
export function assertAfterContinue(o: { mode: CodeMode; brain: { status: string; detail?: string }; opened: string[] }): void {
  const { mode, brain, opened } = o;
  if (mode === 'refused' || mode === 'offline' || mode === 'redeem-offline') return;
  assert.equal(brain.status, 'done', 'Continue after a code = connected, not «No AI yet»');
  assert.match(brain.detail ?? '', /^Connected: /);
  if (mode === 'practice') {
    assert.deepEqual(opened, ['codex://'], 'Continue goes on to Codex practice (the same opener as [Open Codex])');
    assert.match(brain.detail ?? '', /Practice in Codex — Codex is open$/);
  } else assert.deepEqual(opened, [], 'a code that is not a practice code only finishes setup');
}
