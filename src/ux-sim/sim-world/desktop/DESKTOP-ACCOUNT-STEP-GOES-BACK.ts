import { wrapRecovery } from '../../../cli/backup-handoff.js';
// UX-MAIL-382379 — MEMBER-FIRST (대표 12-15 «Evidence command missing for MEMBER-FIRST» JUDGE-BUTLER bounce): the first-run
// account question («Do you have an Elanous account?» · Sign in · Create account · Later) as a registered desktop sim scene on
// the real setup state machine — the same real parts first-run-member.test.ts drives (fake CLI, fake browser pane, fake clock),
// no real host, no network. The scenes are the MEMBER-FIRST cell's states (PR #45092 landed the question without a scene):
//   MEMBER-FIRST       fresh machine → the account question is asked FIRST (before register/vault/keys) · Sign in opens the
//                      built-in pane, never the system browser · after restore the subscription step is skipped (brain usable)
//   MEMBER-FIRST-LATER «Later» → straight on (account:skipped) · remembered as not-now · a restart never asks again · no
//                      back-up offer · a remembered signed-in answer never asks again either
// 🔗 apps/desktop/src/first-run-setup.ts · apps/desktop/src/setup.html (#account card) · PR #45092 · cell UX-MAIL-382379
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import {
  accountQuestionPending, FirstRunSetup, parseFirstRunPolicy, parseSetupAction,
  type FirstRunPolicy, type SetupConsent, type SetupDeps, type SetupView, type SignInProcess,
} from '../../../../apps/desktop/src/first-run-setup.js';
import type { SimWorldScenario } from '../types.js';

// Fixture shape from first-run-member.test.ts (#42315) — values for the fake world, not product bounds.
const MS = 1000;
const SIGN_IN_POLLS = 100;
const LOG_KEEP = 200;
export const policy: FirstRunPolicy = parseFirstRunPolicy({
  desktop_first_run: {
    version: 1,
    installer: { url: 'https://example.test/o/r/releases/latest/download/install.sh', checksums_name: 'SHA256SUMS', args: ['--yes'], download_timeout_ms: MS, run_timeout_ms: MS, progress: [] },
    register: { darwin: ['nexus', 'install', '--launchd'], linux: ['nexus', 'install', '--systemd-user'], timeout_ms: MS },
    restart: { darwin: ['launchctl', 'kickstart'], linux: ['systemctl'], win32: ['systemctl'], timeout_ms: MS },
    health: { wait_ms: 3000, poll_ms: MS },
    shell_keys: { list_args: ['secret', 'shell-keys'], import_args: ['secret', 'shell-keys', '--import'], timeout_ms: MS, consent_file: 'c.json' },
    sign_in: { args: ['onboarding', 'sign-in', '--events'], again_args: ['onboarding', 'sign-in', '--events', '--again'], timeout_ms: MS },
    member: { sign_in_url: 'https://members.example.test/members/', session_cookie_url: 'https://members.example.test',
      session_cookie: '__Host-elanous_member_session', poll_ms: MS, timeout_ms: SIGN_IN_POLLS * MS, cli_timeout_ms: MS },
    vault: { status_args: ['secret', 'list'], timeout_ms: MS },
    eta_sec: { account: 20, restore: 15, vault: 5, backup: 10, keys: 5, register: 10, health: 25, brain: 60, open: 2 },
    retries: { automatic: 1 },
    log: { max_lines: LOG_KEEP },
    fallback_commands: { darwin: ['a'], linux: ['b'], win32: ['c'] },
    windows_kit: { log_file: 'l', resume_task: 'r', poll_ms: MS, timeout_ms: MS, progress: [], restart_match: 'x', fail_match: 'y', done_match: 'z' },
  },
});

const SESSION = 'SYNTHETIC-MEMBER-SESSION-0123456789';
const SHOWN_KEY = 'ELN1-SYNTH-SHOWN';

export function world(o: { signsIn?: boolean; consent?: SetupConsent | null; remote?: 'absent' | 'unknown'; policy?: FirstRunPolicy } = {}) {
  const opened: string[] = [];
  const views: SetupView[] = [];
  const state = { consent: o.consent ?? null as SetupConsent | null, restored: false, pushed: false,
    signedIn: o.consent?.account === 'signed-in', healthy: false, registered: false, remote: o.remote ?? 'absent',
    /** A key of the person's own is in this computer's vault: without one there is nothing to ask about. */ hasKey: o.signsIn !== false };
  const deps: SetupDeps = {
    policy: o.policy ?? policy, platform: 'darwin', uid: 501,
    member: {
      open: (url) => { opened.push(url); if (o.signsIn !== false) state.signedIn = true; },
      readSession: async () => (state.signedIn ? SESSION : null),
    },
    resolveBin: () => '/h/bin/elanous',
    isRegistered: () => state.registered,
    health: async () => (state.healthy ? { up: true, baseUrl: 'http://127.0.0.1:7777', setupMode: false } : { up: false, reason: 'down' }),
    detect: async () => ({ state: 'healthy' as const, bin: '/h/bin/elanous', baseUrl: 'http://127.0.0.1:7777' }),
    httpGet: async () => ({ status: 404, location: null, body: new Uint8Array() }),
    saveInstaller: () => '/tmp/x',
    run: async (_command, args, o) => {
      const line = args.join(' ');
      if (line === 'secret shell-keys') return { code: 0, stdout: `${JSON.stringify({ found: [] })}\n` };
      if (line === 'secret list') return { code: 0, stdout: state.hasKey ? 'id\tstorage\tlast-test\nOPENAI_API_KEY\tfile\tunknown\n' : 'no secrets\n' };
      if (line === 'nexus install --launchd') { state.registered = true; state.healthy = true; return { code: 0, stdout: '' }; }
      if (line === 'secret backup session save --json') return { code: 0, stdout: 'noise line\n{"ok":true}\n' };
      if (line === 'secret backup status --json') return { code: 0, stdout: `noise line\n${JSON.stringify({ ok: true, remote: state.pushed ? 'present' : state.remote, generation: null, localGeneration: null })}\n` };
      if (line === 'secret backup restore --json') return { code: 0, stdout: 'noise line\n{"ok":false,"code":"BACKUP_IMPORT_CONFLICT"}\n' };
      if (line === 'secret backup restore --recovery-key-stdin --json') return { code: 0, stdout: 'noise line\n{"ok":true,"count":2,"generation":3}\n' };
      if (line === 'secret backup push --json') { state.pushed = true; return { code: 0, stdout: 'noise line\n{"ok":true,"id":"x","generation":1}\n' }; }
      if (line === 'secret backup recovery-key --json') return { code: 0, stdout: `noise line\n${JSON.stringify({ ok: true, wrapped: wrapRecovery(SHOWN_KEY, o.input!) })}\n` };
      return { code: 1, stdout: '' };
    },
    spawnSignIn: (_bin, args, onLine) => {
      void args;
      let resolveDone: (code: number | null) => void = () => {};
      const done = new Promise<number | null>((resolve) => { resolveDone = resolve; });
      const proc: SignInProcess = { answer: () => {}, stop: () => resolveDone(0), done };
      queueMicrotask(() => { onLine('{"t":"brain","usable":true}'); onLine('{"t":"done","ok":true,"reason":"already-set"}'); });
      return proc;
    },
    openInPane: () => {},
    readConsent: () => state.consent,
    writeConsent: (value) => { state.consent = value; },
    sleep: () => new Promise((resolve) => setTimeout(resolve, 1)),
    openApp: () => {},
  };
  const setup = new FirstRunSetup(deps);
  setup.onChange((v) => views.push(v));
  return { setup, opened, views, state, deps };
}


export async function until(cond: () => boolean): Promise<void> {
  for (let i: number = 0; i < 1000 && !cond(); i += 1) await new Promise<void>((resolve) => setTimeout(resolve, 1));
  if (!cond()) throw new Error('condition never met');
}

export type World = ReturnType<typeof world>;
export const last = (w: World): SetupView => w.views.at(-1)!;
export type Screen = { click: (id: string) => void; press: (selector: string) => void; enter: (id: string, value: string) => void; input: (id: string, value: string) => void; check: (id: string) => void; submit: (id: string) => void; /** The words a person sees there: null while it, or anything around it, is hidden. */ shown: (id: string) => string | null; close: () => void };

export function screen(w: World): Screen {
  const html: string = readFileSync(new URL('../../../../apps/desktop/src/setup.html', import.meta.url), 'utf8');
  const dom: JSDOM = new JSDOM(html, {
    url: 'https://desktop.example.test/setup.html?lang=en', runScripts: 'dangerously',
    beforeParse: (window) => {
      Object.defineProperty(window, 'elanousMember', { value: { action: (action: import('../../../../apps/desktop/src/member-api.js').MemberFlowAction) => w.setup.answerDesktopMember(action) } });
      window.open = ((target: string) => {
        const action = parseSetupAction(target);
        if (!action) return null;
        switch (action.action) {
          case 'account': w.setup.answerAccount(action.yes); break;
          case 'vault': w.setup.answerVault(); break;
          case 'backup': w.setup.answerBackup(action.answer); break;
          case 'member-issue': w.setup.answerMemberIssue(action.retry); break;
          case 'policy-consent': if (action.answer === 'read') w.opened.push('privacy'); else w.setup.answerPolicyConsent(action.answer === 'agree'); break;
          case 'recovery-key': w.setup.answerRecoveryKey(action.key); break;
          case 'vault-owner': w.setup.answerVaultOwner(action.answer); break;
          case 'recovery-check': w.setup.answerRecoveryCheck(action.choices); break;
          case 'recovery-save': void w.setup.saveRecoveryKey(); break;
        }
        return null;
      }) as typeof window.open;
    },
  });
  const win = dom.window as unknown as { renderSetup: (view: SetupView) => void; document: Document; Event: typeof Event; close: () => void };
  w.setup.onChange((view: SetupView) => win.renderSetup(view));
  const element = (id: string): HTMLElement => {
    const found: HTMLElement | null = win.document.getElementById(id);
    if (!found) throw new Error(`screen element missing: ${id}`);
    return found;
  };
  return {
    click: (id: string) => element(id).click(),
    press: (selector: string) => win.document.querySelector<HTMLElement>(selector)!.click(),
    enter: (id: string, value: string) => { (element(id) as HTMLInputElement).value = value; },
    input: (id: string, value: string) => { (element(id) as HTMLInputElement).value = value; element(id).dispatchEvent(new win.Event('input', { bubbles: true })); },
    check: (id: string) => { (element(id) as HTMLInputElement).checked = true; },
    submit: (id: string) => { element(id).dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true })); },
    shown: (id: string) => element(id).closest('[hidden]') ? null : element(id).textContent,
    close: () => win.close(),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-ACCOUNT-STEP-GOES-BACK',
  title: 'Account recovery, explicit service failures, and recovery-key confirmation',
  async run(ctx) {
    const observe = (w: World, label: string): void => {
      w.setup.onChange((view: SetupView) => ctx.recorder.event('account.view', {
        label, account: view.account?.phase ?? null, issue: view.memberIssue?.reason ?? null,
        restore: view.restore ? (view.restore.error ? 'error' : view.restore.busy ? 'busy' : 'ask') : null,
        backup: view.backup?.phase ?? null, finished: view.finished,
      }));
    };
    // C1/E1: each way out returns to the question. Only the later button commits a decline.
    for (const exit of ['cancel', 'failed', 'closed', 'timeout'] as const) {
      const w: World = world({ signsIn: false });
      const ui: Screen = screen(w);
      observe(w, exit);
      let signal: ((event: 'failed' | 'closed') => void) | undefined;
      w.deps.member!.watchPage = (callback) => { signal = callback; return () => {}; };
      const run: Promise<void> = w.setup.start();
      await until(() => last(w).account?.phase === 'ask');
      ui.click('account-yes');
      await until(() => last(w).account?.phase === 'signing-in' && !!signal);
      if (exit === 'cancel') ui.click('account-cancel');
      else if (exit !== 'timeout') signal!(exit);
      await until(() => last(w).account?.phase === 'ask');
      assert.equal(w.state.consent?.account, undefined);
      if (exit !== 'cancel') assert.ok(last(w).account?.error);
      ui.click('account-no');
      await until(() => last(w).vault?.phase === 'create');
      ui.click('vault-continue');
      await run;
      assert.equal(w.state.consent?.account, 'not-now');
      w.setup.dispose();
      ui.close();
    }
    // C2: each service failure is visible, retry can succeed, and Open always continues.
    for (const failure of ['BACKUP_OFFLINE', 'BACKUP_SESSION_EXPIRED', 'BACKUP_FAILED'] as const) {
      for (const retry of [false, true]) {
        const w: World = world({ signsIn: true, remote: 'absent' });
        const ui: Screen = screen(w);
        observe(w, `${failure}-${retry ? 'retry' : 'open'}`);
        const original: SetupDeps['run'] = w.deps.run;
        let failed: boolean = false;
        w.deps.run = async (bin, args, options) => {
          if (args.join(' ') === 'secret backup status --json' && !failed) {
            failed = true;
            return { code: 0, stdout: JSON.stringify({ ok: false, code: failure }) };
          }
          return original(bin, args, options);
        };
        const run: Promise<void> = w.setup.start();
        await until(() => last(w).account?.phase === 'ask');
        ui.click('account-yes');
        await until(() => !!last(w).memberIssue);
        assert.equal(last(w).memberIssue?.reason, failure === 'BACKUP_OFFLINE' ? 'offline' : failure === 'BACKUP_SESSION_EXPIRED' ? 'expired' : 'server');
        ui.click(retry ? 'member-retry' : 'member-open');
        if (retry && failure === 'BACKUP_SESSION_EXPIRED') { await until(() => last(w).account?.phase === 'ask'); ui.click('account-yes'); }
        if (retry) { await until(() => last(w).backup?.phase === 'offer'); ui.click('backup-no'); }
        await run;
        assert.equal(last(w).finished, true);
        w.setup.dispose();
        ui.close();
      }
    }
    // E2: two failed recoveries do not consume the next attempt.
    {
      const w: World = world({ signsIn: true, remote: 'unknown' });
      const ui: Screen = screen(w);
      observe(w, 'restore');
      const original: SetupDeps['run'] = w.deps.run;
      let attempts: number = 0;
      w.deps.run = async (bin, args, options) => {
        if (args.join(' ') === 'secret backup restore --recovery-key-stdin --json' && attempts++ < 2)
          return { code: 0, stdout: '{"ok":false,"code":"BACKUP_RECOVERY_KEY_INVALID"}' };
        if (args.join(' ') === 'secret backup restore --recovery-key-stdin --json') w.state.restored = true;
        return original(bin, args, options);
      };
      const run: Promise<void> = w.setup.start();
      await until(() => last(w).account?.phase === 'ask');
      ui.click('account-yes');
      for (let i: number = 0; i < 2; i += 1) {
        await until(() => !!last(w).restore && !last(w).restore?.busy);
        ui.enter('restore-input', 'synthetic');
        ui.submit('restore');
        await until(() => attempts > i && !!last(w).restore?.error);
      }
      ui.enter('restore-input', 'synthetic');
      ui.submit('restore');
      await run;
      assert.equal(w.state.restored, true);
      w.setup.dispose();
      ui.close();
    }
    // C3: a wrong selection returns to the key; only both right indices close it.
    {
      const w: World = world({ signsIn: true, remote: 'absent' });
      const ui: Screen = screen(w);
      observe(w, 'key-check');
      const run: Promise<void> = w.setup.start();
      await until(() => last(w).account?.phase === 'ask');
      ui.click('account-yes');
      await until(() => last(w).backup?.phase === 'offer');
      ui.click('backup-yes');
      await until(() => last(w).backup?.phase === 'saved-key');
      ui.click('backup-saved');
      await until(() => last(w).backup?.phase === 'check-key');
      let check = last(w).backup;
      assert.ok(check && check.phase === 'check-key');
      const correct: number[] = check.questions.map((question) => question.choices.indexOf(question.part === 'start' ? SHOWN_KEY.slice(0, 12) : SHOWN_KEY.slice(-12)));
      ui.enter('recovery-choice-0', String((correct[0]! + 1) % check.questions[0]!.choices.length));
      ui.enter('recovery-choice-1', String(correct[1]!));
      ui.submit('backup-check');
      await until(() => { const shown = last(w).backup; return shown?.phase === 'saved-key' && !!shown.error; });
      ui.click('backup-saved');
      await until(() => last(w).backup?.phase === 'check-key');
      check = last(w).backup;
      assert.ok(check && check.phase === 'check-key');
      const answer: number[] = check.questions.map((question) => question.choices.indexOf(question.part === 'start' ? SHOWN_KEY.slice(0, 12) : SHOWN_KEY.slice(-12)));
      assert.ok(answer.every((index) => index >= 0));
      ui.enter('recovery-choice-0', String(answer[0]!));
      ui.enter('recovery-choice-1', String(answer[1]!));
      ui.submit('backup-check');
      await run;
      assert.equal(last(w).finished, true);
      assert.equal(w.setup.logText().join('\n').includes(SHOWN_KEY), false);
      w.setup.dispose();
      ui.close();
    }
    // The page never answers: back to the question with a reason, without an event from the browser.
    {
      const w: World = world({ signsIn: false });
      const ui: Screen = screen(w);
      w.deps.member!.watchPage = () => () => {};
      const run: Promise<void> = w.setup.start();
      await until(() => last(w).account?.phase === 'ask');
      ui.click('account-yes');
      await until(() => !!last(w).account?.error);
      assert.equal(last(w).account?.error, 'The page did not open. Check your internet.');
      ui.click('account-no');
      await until(() => last(w).vault?.phase === 'create');
      ui.click('vault-continue');
      await run;
      w.setup.dispose();
      ui.close();
    }
    // VAULT-OWNER-BOUND-BACKUP: nothing leaves before the person says whose keys these are, and the answer goes to the CLI.
    for (const answer of ['owner-mine', 'company', 'owner-later'] as const) {
      const w: World = world({ signsIn: true, remote: 'absent' });
      const ui: Screen = screen(w);
      const original: SetupDeps['run'] = w.deps.run;
      const pushes: string[] = [];
      w.deps.run = async (bin, args, options) => {
        const line = args.join(' ');
        if (line === 'secret backup status --json')
          return { code: 0, stdout: JSON.stringify({ ok: true, remote: 'absent', vault: { owner: 'none', companyKeys: answer === 'company', account: { companies: ['synthetic-co'], companyLogins: answer === 'owner-later' ? [] : ['synthetic-co'], backups: 0 } } }) };
        if (line.startsWith('secret backup push')) {
          pushes.push(line);
          if (!line.includes('--owner')) return { code: 1, stdout: '{"ok":false,"code":"BACKUP_OWNER_UNKNOWN"}' };
          return original(bin, ['secret', 'backup', 'push', '--json'], options);
        }
        return original(bin, args, options);
      };
      const run: Promise<void> = w.setup.start();
      await until(() => last(w).account?.phase === 'ask');
      ui.click('account-yes');
      await until(() => !!last(w).vaultOwner?.backup);
      assert.equal(last(w).backup, undefined);
      assert.equal(last(w).vaultOwner?.companyKeys, answer === 'company' ? true : undefined);
      // The company's own Google account gets the company's button first; a personal account in the company does not.
      assert.equal(last(w).vaultOwner?.companyFirst, answer === 'owner-later' ? undefined : true);
      if (answer === 'company') { w.setup.answerVaultOwner('personal'); await Promise.resolve(); }
      assert.deepEqual(pushes, []);
      if (answer === 'company') ui.press('#owner-companies button'); else ui.click(answer);
      if (answer === 'company') { await until(() => last(w).backup?.phase === 'saved-key'); await confirmKey(w, ui); }
      // A file that was read back the same is proof enough; a failed or cancelled save keeps the key on screen.
      if (answer === 'owner-mine') {
        await until(() => last(w).backup?.phase === 'saved-key');
        const results: Array<() => Promise<boolean>> = [async () => false, async () => { throw new Error('synthetic'); }, async () => true];
        let asked = 0;
        w.deps.saveRecoveryKey = (key) => { assert.equal(key, SHOWN_KEY); return results[asked++]!(); };
        ui.click('recovery-save');
        await until(() => asked === 1);
        ui.click('recovery-save');
        await until(() => { const shown = last(w).backup; return shown?.phase === 'saved-key' && shown.note === 'not-saved'; });
        ui.click('recovery-save');
      }
      await run;
      assert.equal(w.state.pushed, answer !== 'owner-later');
      assert.deepEqual(pushes, answer === 'owner-mine' ? ['secret backup push --owner personal --json']
        : answer === 'company' ? ['secret backup push --owner company --org synthetic-co --json'] : []);
      w.setup.dispose();
      ui.close();
    }
    // Headquarters keys and a personal account of the same company: said at once, with the way to the company account.
    {
      const w: World = world({ signsIn: true, remote: 'absent' });
      const ui: Screen = screen(w);
      const original: SetupDeps['run'] = w.deps.run;
      w.deps.run = async (bin, args, options) => (args.join(' ') === 'secret backup status --json'
        ? { code: 0, stdout: JSON.stringify({ ok: true, remote: 'absent', vault: { owner: 'none', companyKeys: true, account: { companies: ['synthetic-co'], companyLogins: [], backups: 0 } } }) }
        : original(bin, args, options));
      const run: Promise<void> = w.setup.start();
      await until(() => last(w).account?.phase === 'ask');
      ui.click('account-yes');
      await until(() => last(w).memberIssue?.reason === 'company-account');
      assert.equal(last(w).vaultOwner, undefined);
      ui.click('member-open');
      await run;
      assert.equal(w.state.pushed, false);
      w.setup.dispose();
      ui.close();
    }
    // Another account's vault: said before a backup is offered; another sign-in starts the step over.
    {
      const w: World = world({ signsIn: true, remote: 'absent' });
      const ui: Screen = screen(w);
      const original: SetupDeps['run'] = w.deps.run;
      let signedOut = 0;
      w.deps.member!.signOut = async () => { signedOut += 1; w.state.signedIn = false; };
      w.deps.run = async (bin, args, options) => (args.join(' ') === 'secret backup status --json' && !signedOut
        ? { code: 0, stdout: '{"ok":true,"remote":"absent","vault":{"owner":"other"}}' } : original(bin, args, options));
      const run: Promise<void> = w.setup.start();
      await until(() => last(w).account?.phase === 'ask');
      ui.click('account-yes');
      await until(() => last(w).memberIssue?.reason === 'other-account');
      assert.equal(last(w).backup, undefined);
      ui.click('member-retry');
      await until(() => last(w).account?.phase === 'ask');
      ui.click('account-yes');
      await until(() => last(w).backup?.phase === 'offer');
      assert.equal(signedOut, 1);
      ui.click('backup-no');
      await run;
      w.setup.dispose();
      ui.close();
    }
    return { ok: true };
  },
}];

async function confirmKey(w: World, ui: Screen): Promise<void> {
  ui.click('backup-saved');
  await until(() => last(w).backup?.phase === 'check-key');
  const check = last(w).backup;
  assert.ok(check && check.phase === 'check-key');
  check.questions.forEach((question, index) => ui.enter(`recovery-choice-${index}`,
    String(question.choices.indexOf(question.part === 'start' ? SHOWN_KEY.slice(0, 12) : SHOWN_KEY.slice(-12)))));
  ui.submit('backup-check');
}
