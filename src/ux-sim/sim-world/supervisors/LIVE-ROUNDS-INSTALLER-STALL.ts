// LIVE-ROUNDS-INSTALLER-STALL — one synthetic first-launch scene for the installer boundary.
// It exercises the shipped desktop setup state machine and records the visible text boundary for both
// success and the 8% / 50–75% stalls seen in live rounds. The scene is intentionally offline and deterministic.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { firstRunPolicy, installerProgress, installerStallMessage, installerStallTimeout, type FirstRunPolicy, type RunResult, type SetupDeps, type SetupView } from '../../../../apps/desktop/src/first-run-setup.js';
import { FirstRunSetup } from '../../../../apps/desktop/src/first-run-setup.js';
import type { SimWorldScenario } from '../types.js';

const policy = firstRunPolicy();
const baseUrl = 'http://127.0.0.1:31999';

function scenePolicy(stallTimeoutMs: number): FirstRunPolicy {
  return { ...policy, installer: { ...policy.installer, stallTimeoutMs } };
}

function runRig(options: { readonly lines: readonly string[]; readonly stallTimeoutMs: number; readonly finish: boolean }): {
  readonly deps: SetupDeps; readonly views: SetupView[]; readonly opened: string[];
} {
  let installed = false;
  let registered = false;
  let healthy = false;
  const views: SetupView[] = [];
  const opened: string[] = [];
  const script = new TextEncoder().encode('#!/bin/sh\n');
  const sha = createHash('sha256').update(script).digest('hex');
  const deps: SetupDeps = {
    policy: scenePolicy(options.stallTimeoutMs), platform: 'darwin', uid: 501,
    resolveBin: () => installed ? '/synthetic/elanous' : null,
    isRegistered: () => registered,
    health: async () => healthy ? { up: true, baseUrl, setupMode: false } : { up: false, reason: 'synthetic daemon is down' },
    httpGet: async (url, opts) => {
      if (opts.manualRedirect) return { status: 302, location: 'https://github.com/ElanvitalAI/elanous/releases/download/v1/install.sh', body: new Uint8Array() };
      if (url.endsWith('SHA256SUMS')) return { status: 200, location: null, body: new TextEncoder().encode(`${sha}  install.sh\n`) };
      return { status: 200, location: null, body: script };
    },
    saveInstaller: () => '/synthetic/install.sh',
    run: async (command, args, opts): Promise<RunResult> => {
      if (command === 'bash') {
        for (const line of options.lines) opts.onLine?.(line);
        if (!options.finish) return new Promise<RunResult>((resolve) => setTimeout(() => resolve({ code: null, stdout: '' }), options.stallTimeoutMs + 5));
        installed = true;
        return { code: 0, stdout: '' };
      }
      if (args.join(' ') === 'secret shell-keys') return { code: 0, stdout: '{"found":[]}\n' };
      if (args[0] === 'nexus') { registered = true; healthy = true; return { code: 0, stdout: '' }; }
      return { code: 0, stdout: '' };
    },
    spawnSignIn: (_bin, _args, onLine) => {
      queueMicrotask(() => {
        onLine('{"t":"brain","usable":true}');
        onLine('{"t":"done","ok":true,"reason":"synthetic-ready"}');
      });
      return { answer() {}, stop() {}, done: Promise.resolve(0) };
    },
    openInPane: () => {}, readConsent: () => null, writeConsent: () => {}, sleep: async () => {},
    openApp: (url) => opened.push(url),
  };
  return { deps, views, opened };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-ROUNDS-INSTALLER-STALL',
  title: 'Dedicated first launch completes or visibly explains an installer stall before opening the app',
  async run(ctx) {
    const success = runRig({ lines: ['Installing bun', 'dependencies', 'extract', 'Bootstrap ready'], stallTimeoutMs: 110_000, finish: true });
    const successSetup = new FirstRunSetup(success.deps);
    successSetup.onChange((view) => success.views.push(view));
    await successSetup.start();
    const successView = success.views.at(-1)!;
    assert.equal(successView.finished, true, `C1: first launch reaches finished setup: ${JSON.stringify(successView)}`);
    assert.deepEqual(success.opened, [baseUrl], 'C1: completion opens the functional app window');
    assert.equal(successView.steps.find((step) => step.id === 'install')?.status, 'done');

    const partials = [
      { percent: 8, line: 'Downloading the official installer…' },
      { percent: 50, line: 'fetching dependencies' },
      { percent: 75, line: 'extracting pwa.lean assets' },
    ];
    const stalled: Record<number, { detail: string; retry: string[]; opened: number }> = {};
    for (const partial of partials) {
      const rig = runRig({ lines: [partial.line], stallTimeoutMs: 10, finish: false });
      const setup = new FirstRunSetup(rig.deps);
      setup.onChange((view) => rig.views.push(view));
      await setup.start();
      const view = rig.views.at(-1)!;
      const step = view.steps.find((candidate) => candidate.id === 'install')!;
      assert.equal(step.status, 'failed', `E1: ${partial.percent}% stall is failed, not silently waiting`);
      assert.match(step.detail ?? '', /Installation stopped making progress/);
      assert.ok(view.fallback?.length, 'E1: retry/manual path is visible');
      assert.equal(rig.opened.length, 0);
      stalled[partial.percent] = { detail: step.detail ?? '', retry: [...(view.fallback ?? [])], opened: rig.opened.length };
    }
    assert.equal(installerStallTimeout(policy), 110_000);
    assert.equal(installerProgress(policy, 8, 'fetching dependencies'), 50);
    assert.match(installerStallMessage(110_000), /110 seconds/);
    ctx.recorder.event('installer.first-launch-boundary', {
      photo: 'synthetic setup screen capture represented by the recorded visible state',
      screenText: { success: 'finished; functional window opened', stalled: Object.fromEntries(Object.entries(stalled).map(([percent, row]) => [percent, row.detail])) },
      observed: { successOpened: success.opened, stalledPercentages: Object.keys(stalled).map(Number).sort((a, b) => a - b) },
      timeoutMs: installerStallTimeout(policy),
    });
    return { ok: true };
  },
}];
