// WIN-ONBOARD-ROW-LABEL-WSL-ON-NATIVE — native onboarding names its own rows.
// WSL and Ubuntu appear only when that mode is added; the SCREEN scene renders the real setup.html.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FirstRunSetup, type SetupView } from '../../../../apps/desktop/src/first-run-setup.js';
import { page, visibleText } from '../../../../apps/desktop/src/setup-page.fixture.js';
import windowsPolicy from '../../../../graphs/policies/desktop-win-add-wsl.yaml';
import { kitCheckRowIds, readKitCheck } from '../../../../apps/desktop/src/first-run-win.js';
import type { SimWorldScenario } from '../types.js';

const CHECK = {
  complete: true,
  checkedAt: '2026-12-18T13:40:00+09:00',
  rows: {
    WSL: ['OK', 'WSL 2 is installed'],
    Ubuntu: ['OK', 'Ubuntu-24.04'],
    PowerShell: ['OK', 'pwsh 7'],
    Elanous: ['OK', 'ready'],
  },
  blocked: [],
};

function partial(locale: 'en' | 'ko', rows: string): string {
  return windowsPolicy.windows.add_wsl[locale].partial.replace('{rows}', rows);
}

function screen(view: SetupView, locale = 'ko-KR') {
  const { dom, doc } = page(view, locale);
  try { return visibleText(doc); }
  finally { dom.window.close(); }
}

async function runSetup(addWsl: boolean, markerPath: string) {
  const views: SetupView[] = [];
  const unexpected = (): never => { throw new Error('Unexpected external operation'); };
  const setup = new FirstRunSetup({
    platform: 'win32', uid: 0, flow: addWsl ? 'wsl' : 'first-run',
    detect: async () => ({ state: 'not-installed', bin: null, kitMode: 'elevate' }),
    resolveBin: () => 'native', isRegistered: () => true,
    health: async () => ({ up: true, baseUrl: 'native', setupMode: false }),
    httpGet: unexpected, saveInstaller: unexpected, run: unexpected, openInPane: unexpected,
    runKit: addWsl ? async () => ({ ok: true, restartPending: false }) : unexpected,
    runCli: async args => {
      if (args[0] !== 'doctor') return { code: 0, stdout: '{"found":[]}' };
      if (args[1] === '--upgrade') return { code: 0, stdout: '{"complete":true}' };
      return { code: 0, stdout: '{"results":{"items":[],"exitCode":0}}' };
    },
    spawnSignIn: (_bin, _args, line) => {
      queueMicrotask(() => {
        line('{"t":"brain","usable":true}');
        line('{"t":"done","ok":true,"reason":"already-set"}');
      });
      return { answer() {}, stop() {}, done: Promise.resolve(0) };
    },
    readConsent: () => null, writeConsent() {}, sleep: async () => {}, openApp() {},
  });
  setup.onChange(view => views.push(view));
  let offer = '';
  await setup.start({ install: async () => ({ ok: true, native: true, restartPending: false }) }, 'ko', undefined, {
    ask: async options => { offer = options.detail; return { response: 0 }; },
    native: {
      markerPath, resolveBin: () => 'native', retire: async () => true,
      marker: () => ({ mode: 'native', since: 'current', codes: [] }),
    },
  });
  assert.equal(setup.snapshot().finished, true);
  return { views, offer };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-ONBOARD-ROW-LABEL-WSL-ON-NATIVE',
    title: 'Native onboarding rows come from the mode, and a finished doctor has no partial line',
    async run() {
      assert.deepEqual(kitCheckRowIds('native'), ['PowerShell', 'Elanous']);
      assert.deepEqual(kitCheckRowIds('wsl'), ['WSL', 'Ubuntu', 'PowerShell', 'Elanous']);
      assert.deepEqual(kitCheckRowIds(), ['WSL', 'Ubuntu', 'PowerShell', 'Elanous']);

      const bytes = Buffer.from(JSON.stringify(CHECK));
      const native = readKitCheck(bytes, 'native');
      const wsl = readKitCheck(bytes, 'wsl');
      assert.deepEqual(native?.rows.map(row => row.id), ['PowerShell', 'Elanous']);
      assert.equal(native?.rows.some(row => row.id === 'WSL' || row.id === 'Ubuntu'), false);
      assert.deepEqual(wsl?.rows.map(row => row.id), ['WSL', 'Ubuntu', 'PowerShell', 'Elanous']);
      assert.equal(native?.rows.every(row => row.status === 'OK'), true);

      for (const locale of ['en', 'ko'] as const) {
        const done = partial(locale, '');
        assert.equal(done.includes('부분 완료'), false);
        assert.equal(done.includes('partially complete'), false);
        const failed = partial(locale, 'bun');
        assert.match(failed, /bun/);
        assert.match(failed, /eln doctor --fix --yes/);
        assert.equal(failed.includes('부분 완료'), false);
      }
      return { ok: true };
    },
  },
  {
    id: 'WIN-ONBOARD-ROW-LABEL-WSL-ON-NATIVE-SCREEN',
    title: 'Korean Windows setup screen names the native kit with the Windows label, never WSL or Ubuntu',
    async run() {
      const dir = mkdtempSync(join(tmpdir(), 'setup-screen-'));
      try {
        const marker = join(dir, 'native.json');
        const native = await runSetup(false, marker);
        assert.equal(native.offer, '');
        const phases = new Set<string>();
        for (const view of native.views) {
          const kit = view.steps.find(step => step.id === 'kit');
          if (!kit) continue;
          phases.add(kit.status);
          const face = screen(view);
          assert.match(face, /Windows 에 Elanous 설치/);
          assert.doesNotMatch(face, /WSL|Ubuntu/);
        }
        assert.ok(phases.has('running') && phases.has('done'));
        const final = native.views.at(-1)!;
        assert.ok(screen(final, 'en-US').includes(final.steps[0]!.label));

        const addition = await runSetup(true, marker);
        assert.match(addition.offer, /WSL/);
        const before = addition.views.find(view => view.steps[0]?.mode === 'native');
        assert.ok(before);
        assert.match(screen(before), /Windows 에 Elanous 설치/);
        const after = addition.views.at(-1)!;
        assert.equal(after.steps[0]?.mode, undefined);
        assert.match(screen(after), /WSL · Ubuntu · Elanous 설치/);
        return { ok: true };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
];
