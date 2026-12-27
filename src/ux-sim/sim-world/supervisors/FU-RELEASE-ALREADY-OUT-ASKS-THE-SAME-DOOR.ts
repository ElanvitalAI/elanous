import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRun, defaultDetect, loadRun, readLedger, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RELEASE-ALREADY-OUT-ASKS-THE-SAME-DOOR',
  title: 'A detected release asks for its desktop files before finishing',
  async run(ctx) {
    const version = '0.4.28';
    const files = [`Elanous-${version}-arm64.dmg`, `Elanous-${version}-windows-x64-setup.exe`];
    const failures: string[] = [];
    for (const healed of [false, true]) for (const missing of [...files, null]) {
      const root = join(ctx.universeRoot, `${healed ? 'healed' : 'ordinary'}-${missing ?? 'complete'}`);
      mkdirSync(root, { recursive: true });
      const now = new Date('2026-12-21T21:00:00Z');
      const clock = { rehearsalAt: '2026-12-21T18:00:00Z', cutAt: '2026-12-21T19:00:00Z', publishAt: now.toISOString() };
      const opts = { repo: root, seatState: root, instanceRoot: root, railHqHost: null };
      const state = createRun(root, { version, quick: true, clock, prepDir: join(root, 'prep'), notesFile: join(root, 'notes') }, now, opts);
      for (const st of Object.values(state.steps)) { st.status = 'done'; st.by = 'synthetic-receipt'; }
      state.steps.publish = { status: 'pending' };
      state.healedSigningGate = healed;
      state.done = false;
      saveRun(root, state);
      const starts: string[] = [], incidents: string[] = [];
      const detect = defaultDetect({ repo: root, seatState: root, run: (cmd, args) => {
        if (cmd === 'gh' && args[0] === 'release' && args[1] === 'view') return { status: 0, stdout: JSON.stringify({ publishedAt: now.toISOString(), isDraft: false, assets: files.filter(name => name !== missing).map(name => ({ name })) }) };
        return { status: 1, stdout: '' };
      } });
      const deps: ExecDeps = {
        stateRoot: root, now: () => now, mode: () => 'live', planOptions: opts, detect,
        probes: { now: () => now, readJson: () => null, readLines: () => [], mtimeMs: () => null, watch: async () => null, cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null },
        alive: () => false, post: () => 'fixture-mail', networkUp: () => true,
        incident: async (_key, body) => { incidents.push(body); return true; },
        start: step => { starts.push(step.id); return 12345; },
      };
      await tickRelease(version, deps);
      const final = loadRun(root, version)!;
      const ledger = readLedger(root, version);
      const observed = JSON.stringify({ publish: final.steps.publish, done: final.done, hardStop: final.hardStop, starts, incidents, ledger });
      const expected = missing ? `publish failed, not done, names ${missing}, supervisor incident, and no republish` : 'publish done without republishing';
      const ok = missing
        ? final.steps.publish?.status === 'failed' && !final.done && final.hardStop?.step === 'publish' && final.hardStop.reason.includes(missing) && incidents.some(body => body.includes(missing)) && ledger.some(row => row.kind === 'supervisor-incident') && !starts.includes('publish')
        : final.steps.publish?.status === 'done' && !starts.includes('publish');
      if (!ok) failures.push(`${healed ? 'healed' : 'ordinary'} / ${missing ?? 'complete'}: expected ${expected}; observed ${observed}`);
      ctx.recorder.event('case-verified', { healed, missing, ok });
    }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures.join('\n'));
    return { ok: true };
  },
}];
