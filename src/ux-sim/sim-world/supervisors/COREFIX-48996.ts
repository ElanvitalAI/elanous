import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRun, loadRun, runDir, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

const version = '0.4.26';
const clock = { rehearsalAt: '2026-11-25T13:00:00.000Z', cutAt: '2026-11-25T19:00:00.000Z', publishAt: '2026-11-25T21:00:00.000Z' };
const now = new Date('2026-11-25T12:00:00.000Z');
const commit = 'a'.repeat(40);
const windows = ['desktop-win-sign', 'desktop-win-feed-stage', 'desktop-feed-publish'];

async function exercise(root: string, fail: boolean) {
  const options = { railHqHost: null, seatState: root, uid: 501, cli: 'elanous', repo: root, instanceRoot: root, pregateHosts: ['fixture'] };
  const run = createRun(root, { version, quick: true, prepDir: join(root, 'prepared'), clock }, now, options);
  for (const [id, step] of Object.entries(run.steps)) if (!['desktop-build', ...windows].includes(id)) step.status = 'done';
  saveRun(root, run);
  mkdirSync(dirname(run.prepDir), { recursive: true });
  writeFileSync(join(dirname(run.prepDir), 'cut.sha'), commit);
  const started: string[] = [];
  const deps: ExecDeps = {
    stateRoot: root, planOptions: options, now: () => now, mode: () => 'live',
    probes: { now: () => now, watch: async () => null, mtimeMs: () => null, readJson: () => ({ sha: commit, ok: true }), readLines: () => [], cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [version], installedVersion: async () => null },
    detect: async () => null, alive: () => false, post: () => 'fixture',
    start: (step, _cmd, logPath, rcPath) => {
      started.push(step.id);
      if (step.id === 'desktop-build' && fail) throw new Error('fixture Mac spawn failure');
      writeFileSync(logPath, 'fixture');
      writeFileSync(rcPath, '0');
      const logs = dirname(logPath);
      if (step.id === 'desktop-win-sign') {
        writeFileSync(join(logs, 'installer.exe'), 'abc');
        writeFileSync(join(logs, 'desktop-win-sign.receipt.json'), JSON.stringify({ version, commit, signed: true, windowsSigned: 'signed', signature: 'valid', timestamped: true, assetsDir: logs, installer: 'installer.exe', sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }));
      }
      if (step.id === 'desktop-feed-publish') writeFileSync(join(logs, 'desktop-feed-publish.receipt.json'), JSON.stringify({ version, commit, feedStatus: 'done', feedRunId: '123e4567-e89b-42d3-a456-426614174000' }));
      return 123;
    },
  };
  await tickRelease(version, deps);
  const first = loadRun(root, version)!;
  for (let i = 0; i < 7; i++) await tickRelease(version, deps);
  return { first, last: loadRun(root, version)!, started, logs: runDir(root, version) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48996', title: 'Mac spawn failure defers the stop until Windows feed finishes',
  async run(ctx) {
    const bad = await exercise(join(ctx.universeRoot, 'spawn-fails'), true);
    const normal = await exercise(join(ctx.universeRoot, 'normal'), false);
    const failures: string[] = [];
    const check = (part: string, expected: string, observed: unknown, ok: boolean) => { if (!ok) failures.push(`${part}: expected ${expected}, observed ${JSON.stringify(observed)}`); };
    const badStatuses = windows.map(id => bad.last.steps[id]?.status);
    const normalStatuses = windows.map(id => normal.last.steps[id]?.status);
    check('C1', 'Windows signing, staging and feed done after Mac spawn failure', badStatuses, badStatuses.every(s => s === 'done'));
    check('E1', 'failed Mac spawn deferred with its cause; normal Windows feed done', { firstStop: bad.first.hardStop?.step ?? null, stop: bad.last.hardStop, normal: normalStatuses }, !bad.first.hardStop && bad.last.hardStop?.step === 'desktop-build' && !!bad.last.hardStop.reason.includes('fixture Mac spawn failure') && normalStatuses.every(s => s === 'done'));
    check('U1', 'live tick starts Windows signing, staging and feed before Mac stop', bad.started, windows.every(id => bad.started.includes(id)) && bad.last.hardStop?.step === 'desktop-build');
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
