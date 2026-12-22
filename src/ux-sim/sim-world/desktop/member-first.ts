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
import {
  accountQuestionPending, FirstRunSetup, parseFirstRunPolicy,
  type FirstRunPolicy, type SetupConsent, type SetupDeps, type SetupView, type SignInProcess,
} from '../../../../apps/desktop/src/first-run-setup.js';
import type { SimWorldScenario } from '../types.js';

// Fixture shape from first-run-member.test.ts (#42315) — values for the fake world, not product bounds.
const MS = 1000;
const SIGN_IN_POLLS = 100;
const LOG_KEEP = 200;
const policy: FirstRunPolicy = parseFirstRunPolicy({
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

function world(o: { signsIn?: boolean; consent?: SetupConsent | null; remote?: 'absent' | 'unknown' } = {}) {
  const opened: string[] = [];
  const views: SetupView[] = [];
  const state = { consent: o.consent ?? null as SetupConsent | null, restored: false, pushed: false,
    signedIn: o.consent?.account === 'signed-in', healthy: false, registered: false, remote: o.remote ?? 'absent' };
  const deps: SetupDeps = {
    policy, platform: 'darwin', uid: 501,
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
      if (line === 'secret list') return { code: 0, stdout: 'no secrets\n' };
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

export { world as memberFirstWorld, until as waitForMemberView };

async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !cond(); i += 1) await new Promise((resolve) => setTimeout(resolve, 1));
  if (!cond()) throw new Error('condition never met');
}
const last = (w: ReturnType<typeof world>) => w.views.at(-1)!;
const steps = (w: ReturnType<typeof world>) => last(w).steps.map((s) => `${s.id}:${s.status}`);
export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MEMBER-FIRST',
    title: 'The first-run account question is asked first, sign-in stays in the built-in pane, and a usable brain skips the subscription step (PR #45092, as a sim scene)',
    async run(ctx) {
      // C1/U1 — fresh machine: the account question comes before anything else asks
      const w = world({ signsIn: true, remote: 'unknown' });
      const run = w.setup.start();
      await until(() => last(w).account?.phase === 'ask');
      const askPosition = steps(w).findIndex((s) => s.startsWith('account:'));
      ctx.recorder.event('member-first.asked-first', { steps: steps(w) });
      if (!accountQuestionPending(w.state.consent)) return { ok: false, diff: 'fresh machine must have the account question pending' };
      if (askPosition !== 0) return { ok: false, diff: `account question is not the first step (steps=${steps(w).join(',')})` };
      // Sign in → the built-in pane (never the system browser), then the question is answered
      w.setup.answerAccount(true);
      await until(() => w.opened.length > 0);
      if (!w.opened[0].startsWith('https://')) return { ok: false, diff: `sign-in did not open an https url (${w.opened[0]})` };
      // Recovery key → keys restored → the subscription step is skipped (brain usable)
      await until(() => last(w).restore !== undefined);
      w.setup.answerRecoveryKey(SHOWN_KEY);
      await run;
      const restoredSteps = steps(w);
      ctx.recorder.event('member-first.sign-in', { steps: restoredSteps, opened: w.opened.length });
      assert.ok(restoredSteps.length > 0, 'the setup produced steps');
      if (!restoredSteps.includes('account:done')) return { ok: false, diff: `account step not done (${restoredSteps.join(',')})` };
      if (restoredSteps.some((step) => step.startsWith('brain:') && step !== 'brain:skipped')) return { ok: false, diff: `a usable brain must not run the subscription step (${restoredSteps.join(',')})` };
      if (!restoredSteps.includes('open:done')) return { ok: false, diff: `setup never opened the app (${restoredSteps.join(',')})` };
      if (!w.state.consent || w.state.consent.account !== 'signed-in') return { ok: false, diff: `consent must remember signed-in (${JSON.stringify(w.state.consent)})` };
      w.setup.dispose();
      return { ok: true };
    },
  },
  {
    id: 'MEMBER-FIRST-LATER',
    title: '«Later» goes straight on, is remembered (never asked again — not-now or signed-in), and never offers a back-up (DESKTOP-MEMBER-RESTORE asked-once)',
    async run(ctx) {
      // C2 — «Later»: the next step at once, remembered, no back-up offer
      const w = world();
      const run = w.setup.start();
      await until(() => last(w).account?.phase === 'ask');
      w.setup.answerAccount(false);
      // The next step is the local-vault choice on a fresh machine; drive the UI so the scenario can reach completion.
      await until(() => last(w).vault?.phase === 'create');
      w.setup.answerVault();
      await run;
      const laterSteps = steps(w);
      ctx.recorder.event('member-first.later', { steps: laterSteps });
      if (!laterSteps.includes('account:skipped')) return { ok: false, diff: `«Later» must skip the account step (${laterSteps.join(',')})` };
      if (w.opened.length > 0) return { ok: false, diff: '«Later» must never open the sign-in pane' };
      if (JSON.stringify(w.state.consent) !== JSON.stringify({ account: 'not-now', vault: 'local' })) return { ok: false, diff: `remembered answers wrong (${JSON.stringify(w.state.consent)})` };
      if (w.views.some((v) => v.backup || v.restore)) return { ok: false, diff: '«Later» must not offer a back-up or restore' };
      // E1 — restart with the remembered not-now: no account question again
      const again = world({ consent: w.state.consent });
      await again.setup.start();
      const againSteps = steps(again);
      ctx.recorder.event('member-first.restart-not-now', { steps: againSteps });
      if (again.views.some((v) => v.account)) return { ok: false, diff: `a remembered not-now asked again (${againSteps.join(',')})` };
      // E1 — restart with a remembered signed-in answer: never asks again either
      const signed = world({ consent: { account: 'signed-in', vault: 'local' } as SetupConsent });
      await signed.setup.start();
      const signedSteps = steps(signed);
      ctx.recorder.event('member-first.restart-signed-in', { steps: signedSteps });
      if (signed.views.some((v) => v.account)) return { ok: false, diff: `a remembered signed-in answer asked again (${signedSteps.join(',')})` };
      if (accountQuestionPending({ account: 'not-now' } as SetupConsent) !== false) return { ok: false, diff: 'accountQuestionPending must treat not-now as answered' };
      w.setup.dispose();
      again.setup.dispose();
      signed.setup.dispose();
      return { ok: true };
    },
  },
];
