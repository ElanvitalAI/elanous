// DESKTOP-FIRST-RUN-ONBOARD-WIZARD — Windows first-run wizard shows onboarding doctor table (native + WSL);
// only failed (✗) rows expand with Fix or one-line human step; WSL nobody asked for is a quiet line that says where to switch it on.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import {
  FirstRunSetup, parseFirstRunPolicy, parseSetupAction,
  type SetupDeps, type SetupView, type SignInProcess,
} from '../../../../apps/desktop/src/first-run-setup.js';
import { createWindowsHost } from '../../../../apps/desktop/src/first-run-win.js';
import {
  buildOnboardingDoctorTable, parseOnboardingDoctorJson, showStartupDoctorWarning,
} from '../../../../apps/desktop/src/startup-diagnostics.js';
import { type SimWorldScenario } from '../types.js';

const MS = 1000;
const POLICY = parseFirstRunPolicy({
  desktop_first_run: {
    version: 1,
    installer: { url: 'https://example.test/o/r/releases/latest/download/install.sh', checksums_name: 'SHA256SUMS', args: ['--yes'], download_timeout_ms: MS, run_timeout_ms: MS, progress: [] },
    register: { darwin: ['nexus', 'install'], linux: ['nexus', 'install'], timeout_ms: MS },
    restart: { darwin: ['launchctl'], linux: ['systemctl'], win32: ['systemctl'], timeout_ms: MS },
    health: { wait_ms: 1000, poll_ms: 10 },
    shell_keys: { list_args: ['secret', 'shell-keys'], import_args: ['secret', 'shell-keys', '--import'], timeout_ms: MS, consent_file: 'c.json' },
    sign_in: { args: ['onboarding', 'sign-in', '--events'], again_args: ['onboarding', 'sign-in', '--events', '--again'], timeout_ms: MS },
    member: { sign_in_url: 'https://members.example.test/members/', session_cookie_url: 'https://members.example.test',
      session_cookie: '__Host-elanous_member_session', poll_ms: MS, timeout_ms: 100 * MS, cli_timeout_ms: MS },
    vault: { status_args: ['secret', 'list'], timeout_ms: MS },
    eta_sec: { keys: 5, register: 10, health: 10, brain: 30, open: 2 },
    retries: { automatic: 0 },
    log: { max_lines: 100 },
    fallback_commands: { darwin: ['a'], linux: ['b'], win32: ['c'] },
    windows_kit: { log_file: 'kit.log', resume_task: 'ElanousResume', poll_ms: 10, timeout_ms: 5000, progress: [], restart_match: 'RESTART', fail_match: 'FAIL', done_match: 'DONE' },
  },
});

const SETUP_HTML = readFileSync(new URL('../../../../apps/desktop/src/setup.html', import.meta.url), 'utf8');

async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !cond(); i += 1) await new Promise<void>((r) => setTimeout(r, 5));
  if (!cond()) throw new Error('condition timed out');
}

function renderSetupDom(view: SetupView) {
  const sent: string[] = [];
  const dom = new JSDOM(SETUP_HTML, {
    runScripts: 'dangerously',
    beforeParse(window) { window.open = (u) => { sent.push(String(u)); return null; }; },
  });
  (dom.window as unknown as { renderSetup: (v: SetupView) => void }).renderSetup(view);
  return { dom, doc: dom.window.document, sent };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESKTOP-FIRST-RUN-ONBOARD-WIZARD',
    title: 'Windows first-run wizard shows onboarding doctor table (native + WSL); only failed rows expand with Fix',
    async run(ctx) {
      const state = { nativePythonFixed: false, wslNodeFixed: false };
      const localAppData = join(ctx.universeRoot, 'localappdata');

      // C1a: raw diagnostics modal is suppressed while first-run setup is active.
      let modalShown = false;
      const modalResult = await showStartupDoctorWarning(
        true,
        'Daemon: offline',
        async () => ({ code: 1, stdout: '{"ok":false}' }),
        () => {},
        async () => { modalShown = true; return { response: 0 }; },
        () => false,
        undefined,
        undefined,
        () => true,
      );
      assert.equal(modalShown, false, 'raw diagnostics modal must not obstruct first run');
      assert.equal(modalResult, undefined);
      ctx.recorder.event('modal-suppressed', { modalShown });

      // Fake native & WSL onboarding doctor reports (two failing rows initially -> fix -> all ✓).
      const nativeReport = () => ({
        side: 'native' as const,
        platform: 'win32' as const,
        env: [
          { id: 'os', status: 'info' as const, value: 'Microsoft Windows 11' },
          { id: 'python', status: state.nativePythonFixed ? 'ok' as const : 'fixable' as const, value: state.nativePythonFixed ? 'Python 3.12' : 'Python missing', ...(state.nativePythonFixed ? {} : { fix: 'uv python install 3.12', human: 'Install Python 3.12' }) },
          { id: 'wsl', status: 'ok' as const, value: 'Ubuntu (WSL2 · Running)' },
        ],
        tools: [],
        todo: state.nativePythonFixed ? 0 : 1,
      });
      const wslReport = () => ({
        side: 'wsl' as const,
        platform: 'linux' as const,
        env: [
          { id: 'os', status: 'info' as const, value: 'WSL · Ubuntu' },
        ],
        tools: [
          { tool: 'node', label: 'Node.js', side: 'wsl' as const, installed: state.wslNodeFixed, onPath: state.wslNodeFixed, path: state.wslNodeFixed ? '/usr/bin/node' : null, version: state.wslNodeFixed ? 'v22.0.0' : null, signedIn: null, status: state.wslNodeFixed ? 'ok' as const : 'fixable' as const, ...(state.wslNodeFixed ? {} : { fix: '/usr/local/bin/elanous-wsl-base-tools', notes: ['Node >= 22 required'] }) },
        ],
        todo: state.wslNodeFixed ? 0 : 1,
      });

      const host = createWindowsHost({
        policy: POLICY,
        localAppData,
        sleep: async () => {},
        resumeRunning: async () => false,
        wslExec: async (args) => {
          if (args[0] === '-l') return { code: 0, stdout: Buffer.from('  NAME      STATE           VERSION\n* Ubuntu    Running         2\n', 'utf16le'), executionFailed: false };
          return { code: 0, stdout: Buffer.alloc(0), executionFailed: false };
        },
        runNativeCli: async (args) => {
          if (args.includes('--fix')) state.nativePythonFixed = true;
          return { code: 0, stdout: JSON.stringify(nativeReport()) };
        },
      });
      // Override runCli on host instance to route WSL onboarding doctor cleanly against fake state.
      host.runCli = async (args) => {
        if (args.includes('--fix')) state.wslNodeFixed = true;
        return { code: 0, stdout: JSON.stringify(wslReport()) };
      };

      const views: SetupView[] = [];
      const deps: SetupDeps = {
        policy: POLICY,
        platform: 'win32',
        uid: 0,
        detect: async () => ({ state: 'healthy', bin: 'wsl', baseUrl: 'http://127.0.0.1:7777' }),
        onboardingDoctor: () => host.onboardingDoctor(),
        fixOnboardingDoctor: (side, id) => host.fixOnboardingDoctor(side, id),
        resolveBin: () => 'wsl',
        isRegistered: () => true,
        health: async () => ({ up: true, baseUrl: 'http://127.0.0.1:7777', setupMode: false }),
        httpGet: async () => ({ status: 404, location: null, body: new Uint8Array() }),
        saveInstaller: () => '/tmp/x',
        run: async (_cmd, args) => {
          if (args.join(' ') === 'secret shell-keys') return { code: 0, stdout: '{"found":[]}\n' };
          return { code: 0, stdout: '' };
        },
        spawnSignIn: () => {
          let resolveDone: (c: number | null) => void = () => {};
          const proc: SignInProcess = { answer: () => {}, stop: () => resolveDone(0), done: new Promise((r) => { resolveDone = r; }) };
          queueMicrotask(() => resolveDone(0));
          return proc;
        },
        openInPane: () => {},
        readConsent: () => ({ keys: 'no', ai: 'none' }),
        writeConsent: () => {},
        sleep: async () => {},
        openApp: () => {},
      };

      const setup = new FirstRunSetup(deps);
      setup.onChange((v) => views.push(structuredClone(v)));
      await setup.start();
      await until(() => {
        const last = views.at(-1);
        return Boolean(last?.onboardingDoctor && !last.onboardingDoctorBusy);
      });

      const initialView = views.at(-1)!;
      const initialTable = initialView.onboardingDoctor!;
      assert.equal(initialTable.nativeAvailable, true);
      assert.equal(initialTable.wslAvailable, true);
      assert.equal(initialTable.allPassed, false);
      assert.equal(initialTable.todo, 2);

      // Render in setup.html DOM and verify: native + WSL rows shown, ONLY ✗ rows expand with Fix / human step.
      const dom1 = renderSetupDom(initialView);
      const card1 = dom1.doc.getElementById('onboarding-doctor')!;
      assert.equal(card1.hidden, false, 'onboarding doctor table must be visible');
      const rows1 = [...dom1.doc.querySelectorAll('#ob-rows > li')];
      assert.ok(rows1.some((el) => el.getAttribute('data-ob-side') === 'native'), 'must include native rows');
      assert.ok(rows1.some((el) => el.getAttribute('data-ob-side') === 'wsl'), 'must include WSL rows');

      for (const li of rows1) {
        const passed = li.getAttribute('data-ob-passed') === 'true';
        const expanded = li.querySelector('.ob-expand');
        const fixBtn = li.querySelector('[data-ob-fix]');
        if (passed) {
          assert.equal(expanded, null, `passing row ${li.getAttribute('data-ob-row')} must not expand`);
          assert.equal(fixBtn, null, `passing row ${li.getAttribute('data-ob-row')} must not have Fix button`);
        } else {
          assert.ok(expanded, `failing row ${li.getAttribute('data-ob-row')} must expand`);
          assert.ok(fixBtn || li.querySelector('.ob-human'), `failing row ${li.getAttribute('data-ob-row')} must show Fix button or human step`);
        }
      }

      // Click Fix on the native failing row -> parsed by parseSetupAction -> fixes native:python.
      const nativeFixBtn = dom1.doc.querySelector<HTMLButtonElement>('[data-ob-fix="native:python"]')!;
      assert.ok(nativeFixBtn, 'native:python Fix button must exist');
      nativeFixBtn.click();
      const act1 = parseSetupAction(dom1.sent.at(-1)!)!;
      assert.deepEqual(act1, { action: 'onboarding-fix', side: 'native', id: 'native:python' });
      if (act1.action === 'onboarding-fix') await setup.fixOnboardingRow(act1.side, act1.id);

      // Click Fix on the WSL failing row -> parsed by parseSetupAction -> fixes wsl:node.
      const wslFixBtn = dom1.doc.querySelector<HTMLButtonElement>('[data-ob-fix="wsl:node"]')!;
      assert.ok(wslFixBtn, 'wsl:node Fix button must exist');
      wslFixBtn.click();
      const act2 = parseSetupAction(dom1.sent.at(-1)!)!;
      assert.deepEqual(act2, { action: 'onboarding-fix', side: 'wsl', id: 'wsl:node' });
      if (act2.action === 'onboarding-fix') await setup.fixOnboardingRow(act2.side, act2.id);

      const finalView = views.at(-1)!;
      const finalTable = finalView.onboardingDoctor!;
      assert.equal(finalTable.allPassed, true, 'after fixing both rows, all rows must pass');
      assert.equal(finalTable.todo, 0);

      const dom2 = renderSetupDom(finalView);
      const rows2 = [...dom2.doc.querySelectorAll('#ob-rows > li')];
      assert.ok(rows2.length >= 4);
      for (const li of rows2) {
        assert.equal(li.getAttribute('data-ob-passed'), 'true');
        assert.equal(li.querySelector('.ob-expand'), null, 'no row may remain expanded after all pass');
        assert.equal(li.querySelector('[data-ob-fix]'), null, 'no Fix button may remain after all pass');
      }
      ctx.recorder.event('two-failing-fixed-all-pass', { rows: rows2.length, todo: finalTable.todo });

      // E1: WSL missing -> wizard still shows native rows and WSL as a quiet choice with the way to it, never a fault,
      // and a human-only failing row expands with a one-line human step (no Fix button).
      const noWslHost = createWindowsHost({
        policy: POLICY,
        localAppData,
        sleep: async () => {},
        resumeRunning: async () => false,
        wslExec: async () => ({ code: null, stdout: Buffer.alloc(0), executionFailed: false }),
        wslPresence: async () => 'missing',
        runNativeCli: async () => ({
          code: 0,
          stdout: JSON.stringify({
            side: 'native',
            platform: 'win32',
            env: [
              { id: 'os', status: 'info', value: 'Microsoft Windows 11' },
              { id: 'python', status: 'human', value: 'Python is blocked', human: 'Allow Python in the company settings.' },
              { id: 'winget', status: 'human', value: 'winget is not available', human: 'Install App Installer from Microsoft Store.' },
              { id: 'wsl', status: 'info', value: 'WSL is optional' },
            ],
            tools: [
              { tool: 'codex-cli', label: 'Codex CLI', side: 'native', installed: false, onPath: false, path: null, version: null, status: 'fixable', fix: 'install codex', tier: 'required' },
              { tool: 'docker', label: 'Docker', side: 'native', installed: false, onPath: false, path: null, version: null, status: 'human', optional: true, human: 'download and install Docker Desktop' },
            ],
            todo: 1,
          }),
        }),
      });
      const e1Table = await noWslHost.onboardingDoctor();
      assert.equal(e1Table.nativeAvailable, true);
      assert.equal(e1Table.wslAvailable, false);
      assert.equal(e1Table.allPassed, false);
      const wslRow = e1Table.rows.find((r) => r.id === 'native:wsl');
      assert.ok(wslRow, 'WSL row must remain visible when WSL is missing');
      assert.equal(wslRow.optional, true);
      assert.equal(wslRow.expanded, false);
      assert.equal(wslRow.canFix, false);
      assert.equal(e1Table.todo, 1, 'only the broken required row is something to do');
      const pythonRow = e1Table.rows.find((r) => r.id === 'native:python');
      assert.ok(pythonRow, 'human-only failing row must remain visible');
      assert.equal(pythonRow.passed, false);
      assert.equal(pythonRow.expanded, true);
      assert.equal(pythonRow.canFix, false);
      assert.equal(pythonRow.human, 'Allow Python in the company settings.');
      const e1Dom = renderSetupDom({ ...initialView, onboardingDoctor: e1Table });
      const pythonLi = e1Dom.doc.querySelector('[data-ob-row="native:python"]')!;
      assert.ok(pythonLi.querySelector('.ob-expand'), 'human-only failing row must expand');
      assert.equal(pythonLi.querySelector('[data-ob-fix]'), null, 'human-only failing row must not show a Fix button');
      assert.equal(pythonLi.querySelector('.ob-human')?.textContent, 'Allow Python in the company settings.');
      assert.equal(pythonLi.querySelector('.env-mark')?.textContent, '✗', 'a broken required row stays a fault');
      assert.match(e1Dom.doc.getElementById('ob-title')!.textContent!, /needs attention/);
      for (const id of ['native:wsl', 'native:docker', 'native:codex-cli', 'native:winget']) {
        const li = e1Dom.doc.querySelector(`[data-ob-row="${id}"]`)!;
        assert.equal(li.querySelector('.env-mark')?.textContent, '–', `${id} is a choice, not a fault`);
        assert.equal(li.querySelector('[data-ob-fix]'), null, `${id} must not ask for a repair`);
        assert.match(li.querySelector('.ob-human')?.textContent ?? '', /^Optional\./);
      }
      assert.match(e1Dom.doc.querySelector('[data-ob-row="native:wsl"] .ob-human')!.textContent!, /File › Development environment › Linux side \(WSL\)/);

      // E2: a new PC during its first install: Elanous is not there yet, WSL is not there. The page says nothing about either.
      const newPc = createWindowsHost({
        policy: POLICY, localAppData, sleep: async () => {}, resumeRunning: async () => false,
        wslExec: async () => ({ code: null, stdout: Buffer.alloc(0), executionFailed: false }),
        wslPresence: async () => 'missing',
        runNativeCli: async () => ({ code: null, stdout: '' }),
      });
      const newPcTable = await newPc.onboardingDoctor();
      const newPcDom = renderSetupDom({ ...initialView, onboardingDoctor: newPcTable });
      assert.equal(newPcDom.doc.getElementById('onboarding-doctor')!.hidden, true, 'a first install must not start with a fault');

      // E3: only optional things are missing: the check is all ready.
      const calmDom = renderSetupDom({ ...initialView, onboardingDoctor: { ...e1Table, rows: e1Table.rows.filter((r) => r.id !== 'native:python'), todo: 0, allPassed: true } });
      assert.match(calmDom.doc.getElementById('ob-title')!.textContent!, /all ready/);
      assert.equal(calmDom.doc.querySelector('[data-ob-fix]'), null);
      ctx.recorder.event('wsl-missing-is-a-choice', { wslRowStatus: wslRow.status, canFix: wslRow.canFix, humanOnlyExpanded: true, firstInstallRows: newPcTable.rows.length });

      // Kit setup never reports false success on an empty log even when the process exits 0.
      const emptyKitHost = createWindowsHost({
        policy: POLICY,
        localAppData: join(ctx.universeRoot, 'empty-kit-appdata'),
        sleep: async () => {},
        resumeRunning: async () => false,
        launchKit: async () => ({ code: 0, declined: false }),
      });
      const emptyKitResult = await emptyKitHost.runKit({ mode: 'user', onLine: () => {}, onProgress: () => {} });
      assert.equal(emptyKitResult.ok, false, 'kit setup with no completion log must never report false success');

      // Failure is not a success: invalid JSON never becomes passed.
      assert.equal(parseOnboardingDoctorJson('not json'), null);
      const brokenTable = buildOnboardingDoctorTable(null, null);
      assert.equal(brokenTable.nativeAvailable, false);
      assert.equal(brokenTable.allPassed, false);

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 2, costUsd: 0, timeMs: 10 });
      return {
        ok: true,
        summary: 'Windows first-run wizard shows native + WSL onboarding doctor table, expands only failed rows with Fix, fixes 2 failures to all ✓, and shows optional things as quiet choices.',
        metrics: { rows: rows2.length, todoAfterFix: finalTable.todo },
      };
    },
  },
];
