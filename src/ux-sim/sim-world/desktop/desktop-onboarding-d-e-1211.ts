import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FirstRunSetup, firstRunPolicy, type SetupView } from '../../../../apps/desktop/src/first-run-setup.js';
import type { SimWorldScenario } from '../types.js';

const desktop = join(import.meta.dir, '../../../../apps/desktop');

// C1/E3: check the packaged GUI-init instructions, including the path where System cannot load.
// Actual foreground ownership still requires a Windows desktop.
function checkWizard() {
  const { nsis } = require(join(desktop, 'electron-builder.config.cjs'));
  assert.equal(nsis.include, 'build/installer.nsh');
  const code = readFileSync(join(desktop, nsis.include), 'utf8').replace(/;.*$/gm, '');
  assert.match(code, /^\s*!define MUI_CUSTOMFUNCTION_GUIINIT elanousWizardToFront\s*$/m);
  const body = code.match(/Function elanousWizardToFront\s+([\s\S]*?)FunctionEnd/)?.[1];
  assert.ok(body);
  const instructions = body.trim().split(/\s*\n\s*/);
  assert.deepEqual(instructions, [
    'BringToFront',
    'ClearErrors',
    "System::Call 'user32::SetWindowPos(i $HWNDPARENT, i -1, i 0, i 0, i 0, i 0, i 3)'",
    "System::Call 'user32::SetWindowPos(i $HWNDPARENT, i -2, i 0, i 0, i 0, i 0, i 3)'",
    '${if} ${Errors}',
    'ShowWindow $HWNDPARENT 6',
    'ShowWindow $HWNDPARENT 9',
    'ClearErrors',
    '${endif}',
    'BringToFront',
  ]);
  return instructions;
}

async function joinDuringAI(root: string, accept: boolean) {
  const consent = join(root, accept ? 'accept.json' : 'cancel.json');
  writeFileSync(consent, '{"account":"not-now"}');
  const bin = join(root, 'elanous.exe');
  const baseUrl = 'https://daemon.test';
  const calls: string[] = [];
  const panes: string[] = [];
  let finishAI: (() => void) | undefined;
  let stoppedEarly = false;
  let aiDone = false;
  let view: SetupView;
  const setup = new FirstRunSetup({
    platform: 'win32', policy: firstRunPolicy(), uid: 0,
    detect: async () => ({ state: 'needs-brain', bin, baseUrl, setupMode: false }),
    resolveBin: () => bin, isRegistered: () => true,
    health: async () => ({ up: true, baseUrl, setupMode: false }),
    httpGet: async () => { throw new Error('unexpected download'); },
    saveInstaller: () => { throw new Error('unexpected install'); },
    readConsent: () => JSON.parse(readFileSync(consent, 'utf8')),
    writeConsent: value => writeFileSync(consent, JSON.stringify(value)),
    member: {
      open: url => { panes.push(url); },
      readSession: async () => panes.length ? 'synthetic-member-session' : null,
    },
    run: async (_, args) => {
      const command = args.join(' ');
      calls.push(command);
      if (command === 'secret list') return { code: 0, stdout: 'id\tstorage\nTEST_KEY\tfile\n' };
      if (command === 'secret backup session save --json') return { code: 0, stdout: '{"ok":true}' };
      if (command === 'secret backup status --json') return { code: 0, stdout: '{"ok":true,"remote":"absent"}' };
      throw new Error(command);
    },
    spawnSignIn: (_, args, onLine) => {
      calls.push(args.join(' '));
      const done = new Promise<number>(resolve => {
        finishAI = () => { aiDone = true; onLine('{"t":"done","ok":true,"vendor":"openrouter"}'); resolve(0); };
      });
      return { done, answer() {}, stop() { if (!aiDone) stoppedEarly = true; } };
    },
    sleep: async () => {}, openInPane() {},
    openApp: url => { calls.push('open ' + url); },
  });
  setup.onChange(next => { view = next; });
  const status = (id: string) => view.steps.find(step => step.id === id)?.status;
  async function until(ready: () => boolean, phase: string) {
    // Bound event-loop turns so a missing transition fails inside the scene.
    for (let i = 0; i < 100 && !ready(); i++) await new Promise(resolve => setImmediate(resolve));
    assert.ok(ready(), phase + JSON.stringify([calls, view.steps]));
  }

  assert.equal(setup.joinAccount(), false);
  const run = setup.start();
  await until(() => !!finishAI, 'AI sign-in started');
  assert.equal(status('brain'), 'running');
  assert.equal(setup.joinAccount(), true);
  await until(() => view.account?.phase === 'ask', 'account question');
  assert.equal(status('account'), 'running');
  assert.equal(status('brain'), 'running');
  setup.answerAccount(accept);
  await until(() => status('account') === (accept ? 'done' : 'skipped'), 'account answer');
  assert.equal(status('brain'), 'running');
  assert.deepEqual(panes, accept ? ['https://elanous.ai/members/'] : []);
  assert.equal(stoppedEarly, false);
  finishAI!();
  if (accept) {
    await until(() => view.backup?.phase === 'offer', 'backup offer');
    assert.equal(status('brain'), 'done');
    assert.equal(status('restore'), 'skipped');
    setup.answerBackup('no');
  }
  await until(() => view.finished, 'app opened');
  await run;
  assert.equal(status('brain'), 'done');
  assert.equal(status('open'), 'done');
  assert.equal(setup.joinAccount(), false);
  assert.deepEqual(calls, [
    'secret list', 'onboarding sign-in --events',
    ...(accept ? ['secret backup session save --json', 'secret backup status --json', 'secret list'] : []),
    'open https://daemon.test',
  ]);
  return { accept, calls, stoppedEarly };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-ONBOARDING-D-E-1211',
  title: 'Windows wizard opens in front and File sign-in keeps AI setup running',
  async run(ctx) {
    ctx.recorder.event('desktop.wizard.gui-init', { instructions: checkWizard() });
    for (const accept of [true, false]) {
      ctx.recorder.event('desktop.setup.join', await joinDuringAI(ctx.universeRoot, accept));
    }
    return { ok: true };
  },
}];
