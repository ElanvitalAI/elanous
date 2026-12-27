import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRun, ledger, loadRun, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { stateDirSourceForChild } from '../../../agent/identity-env.js';
import { runTrafficPrep } from '../../../../scripts/release-loop/traffic-prep.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-TRAFFIC-RESTORE-WITHOUT-A-CHANGE',
  title: 'Traffic restore distinguishes a quick release from a lost receipt',
  async run() {
    const root = mkdtempSync(join(tmpdir(), 'traffic-restore-scene-'));
    const now = new Date('2026-12-23T12:00:00Z');
    try {
      for (const [index, mode] of ['unchanged', 'lost', 'receipt', 'held', 'unreadable'].entries()) {
        const dir = join(root, mode); mkdirSync(dir, { recursive: true });
        const version = `0.4.${30 + index}`;
        const trafficFile = join(dir, 'traffic.json');
        const initial = { global: 'yellow', seats: Object.fromEntries(['OP', 'TC', 'MK', 'UX'].map(seat => [seat, { perCycle: 6 }])) };
        writeFileSync(trafficFile, JSON.stringify(initial));
        const repo = join(dir, 'repo'); mkdirSync(join(repo, '.claude', 'wt'), { recursive: true });
        symlinkSync(resolve(import.meta.dir, '../../../..'), join(repo, '.claude', 'wt', `release-${version}`));
        const planOptions = { repo, instanceRoot: dir, railHqHost: null, pregateHosts: [] };
        const state = createRun(dir, { version, quick: true, prepDir: join(dir, 'prepared'), clock: {
          rehearsalAt: '2026-12-21T00:00:00Z', cutAt: '2026-12-22T00:00:00Z', publishAt: '2026-12-23T00:00:00Z',
        } }, now, planOptions);
        for (const step of Object.values(state.steps)) step.status = 'done';
        state.steps['traffic-restore']!.status = 'pending'; state.done = false; saveRun(dir, state);
        if (mode === 'lost' || mode === 'unreadable') ledger(dir, version, { kind: 'started', step: 'traffic-prep' }, now);
        if (mode === 'receipt' || mode === 'held') {
          const result = await runTrafficPrep({ version, cutAt: '2026-12-23T12:30:00Z' }, {
            root: dir, now: () => now, schedule: () => null, baseSha: () => null, traffic: { trafficFile },
          });
          assert.equal(result.ok, true);
          if (mode === 'held') rmSync(join(dir, 'release', version, 'traffic-prep.json'));
        }
        if (mode === 'unreadable') { mkdirSync(join(dir, 'release', version), { recursive: true }); writeFileSync(join(dir, 'release', version, 'traffic-prep.json'), '{'); }
        const deps: ExecDeps = {
          stateRoot: dir, planOptions, now: () => now, mode: () => 'live', probes: {} as ExecDeps['probes'],
          detect: async () => null, alive: () => false, post: () => 'scene',
          start: (_step, cmd, logPath, rcPath) => {
            const r = spawnSync('/bin/sh', ['-c', cmd], { encoding: 'utf8', env: {
              ...process.env,
              ELANOUS_STATE_DIR: dir,
              ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(dir, process.env),
              ELANOUS_RELEASE_TRAFFIC_FILE: trafficFile,
            } });
            writeFileSync(logPath, r.stdout + r.stderr); writeFileSync(rcPath, String(r.status ?? 1)); return process.pid;
          },
        };
        await tickRelease(version, deps); await tickRelease(version, deps);
        const result = loadRun(dir, version)!.steps['traffic-restore']!;
        const output = readFileSync(join(dir, 'release-graph', version, 'logs', 'traffic-restore.log'), 'utf8');
        if (mode === 'unchanged') { assert.equal(result.status, 'done', output); assert.equal(result.exit, 0); assert.match(output, /Nothing was changed\./); }
        if (mode === 'lost' || mode === 'held' || mode === 'unreadable') { assert.notEqual(result.exit, 0, output); assert.match(output, /(?:receipt|error)/i); }
        if (mode === 'receipt') { assert.equal(result.status, 'done', output); assert.equal(JSON.parse(readFileSync(trafficFile, 'utf8')).global, 'yellow'); }
      }
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
