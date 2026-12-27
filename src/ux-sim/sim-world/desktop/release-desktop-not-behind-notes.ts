import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRun, loadRun, readLedger, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Synthetic subprocesses, but the actual live release-graph scheduler and its ledger. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-DESKTOP-NOT-BEHIND-NOTES',
  title: 'Desktop build starts within five minutes after publish, even while notes wait',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'release');
    mkdirSync(root, { recursive: true });
    const version = '0.4.28';
    let now = new Date('2026-12-21T21:00:00Z');
    const clock = { rehearsalAt: '2026-12-21T18:00:00Z', cutAt: '2026-12-21T19:00:00Z', publishAt: now.toISOString() };
    const planOptions = { repo: root, seatState: root, instanceRoot: root, railHqHost: null };
    const state = createRun(root, { version, quick: true, clock, prepDir: join(root, 'prep') }, now, planOptions);
    for (const st of Object.values(state.steps)) { st.status = 'done'; st.by = 'synthetic-receipt'; }
    for (const id of ['publish', 'desktop-build', 'notes-land']) state.steps[id] = { status: 'pending' };
    saveRun(root, state);
    const deps: ExecDeps = {
      stateRoot: root, planOptions, now: () => now, mode: () => 'live',
      probes: { now: () => now, readJson: () => null, readLines: () => [], mtimeMs: () => null,
        watch: async () => null, cells: async () => [], idleSeats: async () => [], landedCount: async () => 0,
        handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null },
      detect: async () => null, alive: () => false, post: () => 'fixture', networkUp: () => true,
      start: (step, _cmd, log, rc) => {
        writeFileSync(log, 'synthetic child');
        // Keep notes and build outstanding; only publish exits successfully.
        if (step.id === 'publish') writeFileSync(rc, '0');
        return 12345;
      },
    };
    // Model an already-running publish and a build not yet started at completion.
    state.steps.publish = { status: 'running', pid: 12345, startedAt: now.toISOString() };
    saveRun(root, state);
    const logs = join(root, 'release-graph', version, 'logs');
    mkdirSync(logs, { recursive: true });
    writeFileSync(join(logs, 'publish.rc'), '0');
    writeFileSync(join(logs, 'publish.log'), 'synthetic publication');
    now = new Date(now.getTime() + 30_000);
    await tickRelease(version, deps);
    const rows = readLedger(root, version);
    const published = rows.find(r => r.kind === 'step-done' && r.step === 'publish');
    const build = rows.find(r => r.kind === 'started' && r.step === 'desktop-build');
    const elapsed = Date.parse(String(build?.at)) - Date.parse(String(published?.at));
    if (!published || !build || !Number.isFinite(elapsed) || elapsed < 0 || elapsed > 300_000) {
      return simWorldFailure('desktop build did not start within five minutes after publication',
        `publish=${published?.at ?? 'missing'} desktop-build=${build?.at ?? 'missing'} elapsedMs=${elapsed}`);
    }

    // Exercise the real scheduler with a failed public CLI check after both signed builds are ready.
    const failedRoot = join(ctx.universeRoot, 'cli-failure');
    const failedOptions = { repo: failedRoot, seatState: failedRoot, instanceRoot: failedRoot, railHqHost: null };
    const failed = createRun(failedRoot, { version, quick: true, profile: 'normal', clock, prepDir: join(failedRoot, 'prep') }, now, failedOptions);
    for (const st of Object.values(failed.steps)) { st.status = 'done'; st.by = 'graph'; st.exit = 0; }
    for (const id of ['notes-land', 'docs', 'rail', 'desktop-feed-publish', 'desktop-mac-feed']) failed.steps[id] = { status: 'pending' };
    failed.steps['cli-version'] = { status: 'running', pid: 9876, startedAt: now.toISOString() };
    saveRun(failedRoot, failed);
    const failedLogs = join(failedRoot, 'release-graph', version, 'logs');
    mkdirSync(failedLogs, { recursive: true });
    writeFileSync(join(failedLogs, 'cli-version.rc'), '1');
    writeFileSync(join(failedLogs, 'cli-version.log'), 'version mismatch');
    const started: string[] = [];
    const failedDeps: ExecDeps = { ...deps, stateRoot: failedRoot, planOptions: failedOptions,
      start: (step, _cmd, log, rc) => { started.push(step.id); writeFileSync(log, 'synthetic child'); writeFileSync(rc, '0'); return 9877; } };
    for (let i = 0; i < 4; i++) await tickRelease(version, failedDeps);
    const after = loadRun(failedRoot, version)!;
    if (after.hardStop || after.profile !== 'normal' || readLedger(failedRoot, version).some(row => row.kind === 'hard-stop') || after.steps['cli-version']?.exit !== 1 ||
        ['desktop-feed-publish', 'desktop-mac-feed'].some(id => after.steps[id]?.status !== 'skipped' || started.includes(id)) ||
        ['notes-land', 'docs', 'rail'].some(id => !started.includes(id)))
      return simWorldFailure('CLI failure did not isolate the desktop feeds', JSON.stringify({ hardStop: after.hardStop, started, steps: after.steps }));
    return { ok: true };
  },
}];
