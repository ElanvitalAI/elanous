import { expect, test } from 'bun:test';
import { reviewIsolation, simWorldScenarios } from '../ux-sim/sim-world/land/win-real-machine-gate.js';
import { mergeFixture } from '../ux-sim/sim-world/land/smart-receipt-common.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLiveReviewHold } from './review-hold.js';
import { landTrainPolicyPath } from './train/live.js';
import { winPolicy, winStore } from './win-real-machine.js';
import { winPolicy as directWinPolicy } from './win-real-machine-policy.js';

test('land train policy path accepts POSIX and Windows graph paths', () => {
  expect(landTrainPolicyPath('/repo/graphs/land/train.yaml')).toBe('/repo/graphs/policies/land-train.yaml');
  expect(landTrainPolicyPath('C:\\repo\\graphs\\land\\train.yaml')).toBe('C:\\repo\\graphs/policies/land-train.yaml');
});

test('Windows intake boards fast-lane scripts and isolates failed migration reviews', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'win-intake-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('legacy policy export shares the extracted cached policy', () => {
  expect(winPolicy).toBe(directWinPolicy);
  expect(winPolicy()).toBe(directWinPolicy());
});

const head = 'a'.repeat(40);
const pr = { number: 123, head, title: 'native', files: ['scripts/win/install.ps1'] };
// LAND-REVIEW-FIRST-PATHS (5bf80314879b): `scripts/win/install.ps1` matches `review_first` (`install`), so it requires a clearing review
// even in the absence window; use a Windows product path outside `review_first` when testing Windows admission during absence.
const winAdmissionPr = { number: 123, head, title: 'native', files: ['src/platform/default-shell.ts'] };

test('live admission queues Windows checks without a receipt', () => {
  const root = mkdtempSync(join(tmpdir(), 'win-gate-'));
  try {
    const gate = createLiveReviewHold({ stateRoot: root, configRoot: root, accept: () => true,
      postLand: () => true, nowIso: () => '2026-12-15T13:25:00Z', carries: () => ({ same: false, unmeasured: false, reason: 'changed' }) });
    expect(gate.admission(winAdmissionPr, null, null)).toMatchObject({ admit: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const next = 'b'.repeat(40);
const patchId = 'c'.repeat(40);
const pass = { pr: pr.number, head, result: 'pass', host: 'lab', summary: '3 pass · 0 fail · 장면 1 GREEN' } as const;
const waiver = { pr: pr.number, head, result: 'waived', by: 'OP', reason: 'lab offline' } as const;

function fixture(run: (store: ReturnType<typeof winStore>, root: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'win-gate-'));
  try { run(winStore(root, () => patchId), root); }
  finally { rmSync(root, { recursive: true, force: true }); }
}

test('product paths include adapters, packaging, root scripts and desktop', () => fixture(store => {
  for (const path of ['scripts/win/install.ts', 'setup.ps1', 'src/platform/default-shell.ts', 'src/platform/dpapi-node.ts',
    'src/platform/ssh-command.ts', 'apps/desktop/src/first-run-win-native.ts', 'apps/desktop/src/sub/win.ts']) {
    expect(store.decide({ ...pr, files: [path] })).toBe('missing');
  }
}));

test('same head only when the repository cannot be measured', () => fixture((store, root) => {
  store.write(pass);
  expect(winStore(root, () => null).decide(pr)).toBe('receipt-pass');
  expect(store.decide({ ...pr, head: next })).toBe('missing');
  expect(winStore(root, () => 'd'.repeat(40)).decide({ ...pr, head: next })).toBe('missing');
  expect(winStore(root, () => null).decide({ ...pr, head: next })).toBe('missing');
  expect(store.decide({ ...pr, number: 124 })).toBe('missing');
}));

test('same-head evidence takes precedence over other heads', () => fixture(store => {
  store.write(pass);
  store.write({ ...pass, head: next, result: 'fail', summary: '2 pass · 1 fail' });
  expect(store.decide(pr)).toBe('receipt-pass');
  expect(store.decide({ ...pr, head: next })).toBe('receipt-fail');
}));

test('excluded test, scene and docs paths do not exempt mixed changes', () => fixture(store => {
  const files = ['src/platform/win.test.ts', 'src/ux-sim/fixture.ps1', 'docs/demo.ps1'];
  expect(store.decide({ ...pr, files })).toBe('not-windows');
  expect(store.decide({ ...pr, files: [...files, 'src/platform/windows-credential-root.ts'] })).toBe('missing');
}));

test('unrelated or disabled never read git', () => fixture((_, root) => {
  let reads = 0;
  const git = () => { reads++; return null; };
  expect(winStore(root, git).decide({ ...pr, files: ['src/chat/input.ts'] })).toBe('not-windows');
  expect(winStore(root, git, { ...winPolicy(), enabled: false }).decide(pr)).toBe('not-windows');
  expect(reads).toBe(0);
}));

test('OP waiver is head-bound and audited', () => fixture(store => {
  expect(() => store.write({ ...waiver, by: 'other' })).toThrow();
  expect(() => store.write({ ...waiver, reason: ' ' })).toThrow();
  store.write(waiver);
  expect(store.decide(pr)).toBe('waived');
  expect(store.decide({ ...pr, head: next })).toBe('missing');
  expect(store.show(pr.number)).toMatchObject([waiver]);
}));

test('one JSON line per event, no raw log, private host or path', () => fixture((store, root) => {
  const log = join(root, 'private-fixture');
  writeFileSync(log, 'sensitive-fixture');
  store.write({ ...pass, host: 'private-fixture', log });
  const path = join(root, winPolicy().receipt_dir, '123.jsonl');
  const raw = readFileSync(path, 'utf8');
  expect(raw.trim().split('\n')).toHaveLength(1);
  expect(raw).not.toContain('fixture');
  expect(JSON.parse(raw)).toMatchObject({ pr: 123, head, patchId, result: 'pass', by: 'OP',
    rows: pass.summary, logSha256: expect.stringMatching(/^[a-f0-9]{64}$/), at: expect.any(String) });
  writeFileSync(path, raw + '{');
  expect(store.decide(pr)).toBe('missing');
}));

test('invalid receipt fields fail closed', () => fixture((store, root) => {
  expect(() => store.write({ ...pass, summary: '1 pass · 1 fail' })).toThrow();
  expect(() => store.write({ ...pass, summary: '0 pass · 0 fail' })).toThrow();
  expect(() => store.write({ ...pass, head: 'short' })).toThrow();
  expect(() => store.write({ ...pass, summary: 'private-fixture' })).toThrow();
  expect(() => store.write({ ...waiver, reason: 'C:/Users/private-fixture' })).toThrow();
  expect(() => winStore(root, () => null).write(pass)).toThrow();
  expect(store.show(pr.number)).toEqual([]);
}));

test('missing machine receipt preserves review-required', () => fixture((_, root) => {
  const gate = createLiveReviewHold({ stateRoot: root, configRoot: root, accept: () => true,
    postLand: () => true, nowIso: () => '2027-01-01T00:00:00Z',
    carries: () => ({ same: false, unmeasured: false, reason: 'changed' }) });
  expect(gate.admission(pr, null, null)).toMatchObject({ admit: false, cls: 'review-required' });
}));

test('desktop windows are not Windows platform changes', () => fixture(store => {
  const files = ['atelier-app/settings-window.ts', 'atelier-canvas/canvas-window.ts', 'shell/app-window.ts',
    'booth-studio/booth-studio-window.ts', 'main-window-bounds.ts', 'window-front.ts', 'app-view-window.ts',
    'credit-redeem/grant-screen-window.ts', 'atelier-storyboard/storyboard-window.ts', 'seminar-rehearsal-win16.ts'];
  expect(store.decide({ ...pr, files: files.map(f => 'apps/desktop/src/' + f) })).toBe('not-windows');
}));

test('PowerShell tests alone never require a machine receipt', () => fixture(store => {
  expect(store.decide({ ...pr, files: ['scripts/windows-setup-pwsh.test.ps1', 'scripts/windows-setup-restart.test.ps1'] })).toBe('not-windows');
}));

test('Windows product paths outside platform and desktop adapters', () => fixture(store => {
  for (const path of [
    'src/nexus/config/secrets/dpapi-envelope.ts', 'src/nexus/install/windows-logon.ts', 'src/ui/windows-limited-mode.ts',
    'src/cli/doctor-win-native-caps.ts', 'src/release/win-release-contract.ts', 'src/release/windows-pilot.ts',
    'src/release/windows-pilot-contract.ts', 'apps/desktop/src/wsl-keepalive.ts', 'apps/desktop/src/wsl-path.ts',
    'apps/desktop/src/wsl-onboarding.html', 'src/desktop/wsl-first-run.ts', 'src/cli/machine-wsl-setup.ts',
    'src/cli/machine-wsl-diagnosis.ts', 'src/cli/onboarding-wsl.ts',
  ]) expect(store.decide({ ...pr, files: [path] }), path).toBe('missing');
}));

test('same head orders explicit hold, pending review, then admission', () => fixture((_, root) => {
  let now = '2027-01-01T00:00:00Z';
  const gate = createLiveReviewHold({ stateRoot: root, configRoot: root, accept: () => true, postLand: () => true,
    nowIso: () => now, carries: () => ({ same: false, unmeasured: false, reason: 'changed' }) });
  expect(gate.admission(winAdmissionPr, null, 'stop')).toMatchObject({ cls: 'held', why: expect.stringContaining('stop') });
  expect(gate.admission(winAdmissionPr, null, null)).toMatchObject({ cls: 'review-required' });
  now = '2026-12-15T13:25:00Z';
  expect(gate.admission(winAdmissionPr, null, null)).toMatchObject({ admit: true });
}));

test('main Windows inventory stays gated without receipts', () => fixture(store => {
  const paths = [
    'apps/desktop/build/verify-windows-installer.ps1',
    'apps/desktop/src/app-deploy-one.ts', 'apps/desktop/src/app-runner-sandbox.ts', 'apps/desktop/src/auto-update.ts',
    'apps/desktop/src/credit-redeem/code-brain.ts', 'apps/desktop/src/first-run-host.ts', 'apps/desktop/src/first-run-setup.ts',
    'apps/desktop/src/first-run-win-native.ts', 'apps/desktop/src/first-run-win.ts', 'apps/desktop/src/main.ts',
    'apps/desktop/src/project-folders.ts', 'apps/desktop/src/utility-folder-pick.ts', 'apps/desktop/src/win-nodistro-sim.ts',
    'apps/desktop/src/win-sign-update.ts', 'apps/desktop/src/win-upgrade-guard.ts',
    'graphs/policies/desktop-win-native-caps-limits.yaml', 'graphs/policies/desktop-win-native-caps.yaml',
    'graphs/policies/desktop-win-native-fallback.yaml', 'graphs/policies/desktop-windows-lowspec.yaml',
    'graphs/policies/shell-profiles.yaml', 'scripts/install.ps1', 'scripts/win/browser-bridge-probe.ts',
    'scripts/win/native-live-probe.ps1', 'scripts/win/native-live-probe.ts', 'scripts/win/pty-probe.ps1',
    'scripts/windows-setup.ps1', 'scripts/windows-pilot-receipt.ts', 'scripts/windows-setup-text.ts',
    'scripts/windows-setup-video.ts', 'scripts/fleet/wsl-node-setup.sh', 'apps/desktop/build/windows-signing.cjs',
    'apps/desktop/scripts/win-build-smoke.ts', 'apps/desktop/scripts/win-sign-update.ts',
    'graphs/policies/land-win-real-machine.yaml', 'src/land-graph/win-real-machine.ts',
    'plugins/release-win-smoke/graphs/release-win-smoke.yaml',
    'src/nexus/config/secrets/file-backend.ts', 'src/platform/default-shell.ts', 'src/platform/dpapi-node.ts',
    'src/platform/dpapi.ts', 'src/platform/git-command.ts', 'src/platform/private-mode.ts',
    'src/platform/process-tree-probe.ts', 'src/platform/process-tree.ts', 'src/platform/win-native-caps.ts',
    'src/platform/win-path.ts', 'src/platform/windows-credential-root.ts', 'src/plugin-hooks/shell-hook.ts',
    'src/shell-runner/file-engine.ts',
  ];
  for (const path of paths) expect(store.decide({ ...pr, files: [path] }), path).toBe('missing');
}));

test('review request throws: Windows PR stays queued and the next unrelated PR boards', async () => {
  const root = mkdtempSync(join(tmpdir(), 'win-review-'));
  try {
    const { holds, queued, boarded, events, first } = await reviewIsolation(root);
    expect({ holds, queued, boarded }).toEqual({ holds: [46741], queued: true, boarded: [46742] });
    expect(events).toEqual([{ event: 'train.review-ask-ahead', pr: 46741, head: first, state: 'failed', why: 'review-request-failed' }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('real-machine pass carries across a docs-only descendant, not a Windows descendant', async () => {
  const root = mkdtempSync(join(tmpdir(), 'win-descendant-'));
  try {
    const f = mergeFixture(root);
    f.git('checkout', '-q', '--detach', f.oldHead);
    mkdirSync(join(f.repo, 'docs/conductor'), { recursive: true });
    const docs = f.commit('docs/conductor/notes.md', 'docs only\n');
    const windows = f.commit('setup.ps1', 'echo changed\n');
    const store = winStore(root, f.patch, undefined, f.repo);
    store.write({ ...pass, head: f.oldHead });
    expect(store.decide({ ...pr, head: docs })).toBe('receipt-pass');
    expect(store.decide({ ...pr, head: windows })).toBe('missing');
    store.write({ ...pass, head: f.oldHead, result: 'fail', summary: '2 pass · 1 fail' });
    expect(store.decide({ ...pr, head: docs })).toBe('receipt-fail');
    store.write({ ...waiver, head: f.oldHead });
    expect(store.decide({ ...pr, head: docs })).toBe('missing');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
