// DESKTOP-POLICY-CONSENT — a member who joined under the earlier privacy policy turns the key backup on: asked once, in the window.
// The real setup machine and the real page; the CLI (`member consent`, `secret backup`) is a stand-in with the real answers' shape.
// 🔗 supervisors/CONSENT-WHEN-TURNING-ON (the server's side) · apps/desktop/src/first-run-setup.ts policyConsent
import assert from 'node:assert/strict';
import { last, screen, until, world } from './DESKTOP-ACCOUNT-STEP-GOES-BACK.js';
import type { SimWorldScenario } from '../types.js';

const POLICY = '2031-02-03'; // the server's date, not one the app could know

function member(o: { failOnce?: boolean; elsewhere?: boolean; statusDown?: boolean } = {}) {
  const w = world({ signsIn: true, remote: 'absent' });
  const server = { agreed: false, pushes: 0, accepted: [] as string[], fail: o.failOnce === true, input: [] as string[] };
  const original = w.deps.run;
  const json = (value: object) => ({ code: 0, stdout: `noise line\n${JSON.stringify(value)}\n` });
  w.deps.run = async (bin, args, options) => {
    const line = args.join(' ');
    if (line === 'secret backup status --json') {
      return json({ ok: true, remote: w.state.pushed ? 'present' : 'absent', generation: null, localGeneration: null, backupKeys: { count: 1, localOnly: [] } });
    }
    if (line === 'secret backup push --json') {
      server.pushes++;
      if (!server.agreed) { if (o.elsewhere) server.agreed = true; return json({ ok: false, code: 'POLICY_CONSENT_REQUIRED' }); }
    }
    if (line === 'member consent status --json --session-stdin') {
      server.input.push(options.input ?? '');
      return json(o.statusDown ? { ok: false, code: 'OFFLINE' } : { ok: true, privacy: server.agreed ? null : POLICY });
    }
    if (line.startsWith('member consent accept')) {
      server.accepted.push(args[args.indexOf('--privacy') + 1]!);
      if (server.fail) { server.fail = false; return json({ ok: false, code: 'OFFLINE' }); }
      server.agreed = true;
      return json({ ok: true, privacy: null });
    }
    return original(bin, args, options);
  };
  return { w, server, ui: screen(w) };
}
/** Signed in, one key here, no backup yet: the person says yes to the backup. */
async function saysYes(m: ReturnType<typeof member>): Promise<Promise<void>> {
  const run = m.w.setup.start();
  await until(() => last(m.w).account?.phase === 'ask');
  m.ui.click('account-yes');
  await until(() => last(m.w).backup?.phase === 'offer');
  m.ui.click('backup-yes');
  return Promise.resolve(run);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-POLICY-CONSENT',
  title: 'An earlier member is asked about the new privacy policy once, and only a saved yes turns the backup on',
  async run(ctx) {
    const note = (part: string): void => { ctx.recorder.event('policy-consent', { part }); };
    // C1 — yes: the box starts empty, the button waits for it, the policy can be read, and the backup goes on by itself.
    {
      const m = member(), started = saysYes(m);
      await until(() => !!last(m.w).policyConsent);
      assert.ok(m.ui.shown('policy-title') && m.ui.shown('policy-why')!.includes('Elanous cannot read it'));
      assert.equal(m.ui.shown('policy-error'), null);
      m.ui.click('policy-yes'); // nothing ticked: nothing happens
      m.ui.click('policy-read');
      await new Promise((resolve) => setTimeout(resolve, 5)); // the page's own events
      assert.equal(m.server.accepted.length, 0);
      assert.ok(m.w.opened.includes('privacy') && last(m.w).policyConsent);
      m.ui.click('policy-agree'); m.ui.click('policy-yes');
      await until(() => last(m.w).backup?.phase === 'saved-key');
      assert.deepEqual([m.server.accepted, m.server.pushes, m.w.state.pushed], [[POLICY], 2, true]);
      assert.equal(m.ui.shown('policy-title'), null);
      assert.ok(m.server.input.every((session) => session.length > 0)); // the sign-in goes through standard input
      m.w.setup.answerBackup('kept'); await started; m.w.setup.dispose(); m.ui.close(); note('C1');
    }
    // C2 — not now: nothing is sent or written down, the window says so and goes on.
    {
      const m = member(), started = saysYes(m);
      await until(() => !!last(m.w).policyConsent);
      m.ui.click('policy-later'); await started;
      assert.deepEqual([m.server.accepted, m.server.pushes, m.w.state.pushed], [[], 1, false]);
      assert.equal(last(m.w).steps.find((step) => step.id === 'backup')!.detail, 'Not turned on. Everything else keeps working.');
      m.w.setup.dispose(); m.ui.close(); note('C2');
    }
    // E1 — the yes could not be saved: said on the card, still off; the next try works.
    {
      const m = member({ failOnce: true }), started = saysYes(m);
      await until(() => !!last(m.w).policyConsent);
      m.ui.click('policy-agree'); m.ui.click('policy-yes');
      await until(() => last(m.w).policyConsent?.again === true);
      assert.ok(m.ui.shown('policy-error')!.includes('could not be saved'));
      assert.equal(m.w.state.pushed, false);
      m.ui.click('policy-yes');
      await until(() => last(m.w).backup?.phase === 'saved-key');
      m.w.setup.answerBackup('kept'); await started; m.w.setup.dispose(); m.ui.close(); note('E1');
    }
    // E2 — agreed on another computer in between: not asked here at all.
    {
      const m = member({ elsewhere: true }), started = saysYes(m);
      await until(() => last(m.w).backup?.phase === 'saved-key');
      assert.equal(m.w.views.some((view) => view.policyConsent), false);
      m.w.setup.answerBackup('kept'); await started; m.w.setup.dispose(); m.ui.close(); note('E2');
    }
    // E3 — the server cannot say which policy: no card that could be agreed to, the usual «try again» instead.
    {
      const m = member({ statusDown: true }), started = saysYes(m);
      await until(() => !!last(m.w).memberIssue);
      assert.equal(m.w.views.some((view) => view.policyConsent), false);
      m.ui.click('member-open'); await started;
      assert.deepEqual([m.server.accepted, m.w.state.pushed], [[], false]);
      m.w.setup.dispose(); m.ui.close(); note('E3');
    }
    return { ok: true };
  },
}];
