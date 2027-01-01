// Exercise the release graph with fake step processes, including its persisted rehearsal receipt.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRehearsal, createRun, loadRun, rehearsalReceiptPath, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const clock = { rehearsalAt: '2026-12-20T13:00:00.000Z', cutAt: '2026-12-20T19:00:00.000Z', publishAt: '2026-12-20T21:00:00.000Z' };
const REPO = join(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REHEARSAL-REFUSAL-IS-NOT-A-PRODUCT-FAILURE',
  title: 'A refused rehearsal is not a product failure',
  async run(ctx) {
    // The product-facing release check uses a mirror for main and a distinct destination for release/<v>.
    const releaseCheck = spawnSync('python3', ['-c', `
import importlib.util, json, subprocess, tempfile
from pathlib import Path
spec = importlib.util.spec_from_file_location('pregate', 'seat-state/RES/tools/pregate.py')
mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
def git(*args, cwd=None): return subprocess.run(['git', *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()
with tempfile.TemporaryDirectory() as td:
    root = Path(td); source = root/'source'; mirror = root/'mirror.git'; authority = root/'authority.git'; server = root/'server.git'
    git('init', '-q', '-b', 'main', str(source)); git('config', 'user.name', 'scene', cwd=source); git('config', 'user.email', 'scene@example.invalid', cwd=source)
    (source/'main.txt').write_text('main\\n'); git('add', '.', cwd=source); git('commit', '-qm', 'main', cwd=source); main = git('rev-parse', 'HEAD', cwd=source)
    git('clone', '-q', '--bare', str(source), str(mirror)); git('clone', '-q', '--bare', str(source), str(authority)); git('clone', '-q', '--bare', str(mirror), str(server))
    git('remote', 'add', 'github', str(authority), cwd=server); ref = 'refs/heads/release/scene'; git('update-ref', ref, main, cwd=authority)
    main_from_mirror = subprocess.run(['git', '-C', str(server), 'ls-remote', 'origin', 'refs/heads/main'], capture_output=True, text=True).stdout.split()[0]
    mod.verify_worker_release_ref(server, 'github', ref, main, 'RELEASE_REF_MISMATCH')
    (source/'release.txt').write_text('moved\\n'); git('add', '.', cwd=source); git('commit', '-qm', 'moved', cwd=source); moved = git('rev-parse', 'HEAD', cwd=source); git('fetch', '-q', str(source), moved, cwd=authority); git('update-ref', ref, moved, cwd=authority)
    try: mod.verify_worker_release_ref(server, 'github', ref, main, 'RELEASE_REF_MISMATCH')
    except RuntimeError as error:
        print(json.dumps({'mainFromMirror': main_from_mirror, 'expected': main, 'observed': moved, 'message': str(error)})); raise SystemExit(0)
    raise SystemExit('release-ref check accepted moved destination')
`], { cwd: REPO, encoding: 'utf8', timeout: 120_000 });
    if (releaseCheck.status !== 0) {
      return simWorldFailure(`expected RELEASE_REF_MISMATCH with expected=${'original commit'} observed=${'destination commit'}, observed ${releaseCheck.stdout}\n${releaseCheck.stderr}`, 'release mismatch check failed');
    }
    let releaseEvidence: Record<string, string>;
    try { releaseEvidence = JSON.parse(releaseCheck.stdout.trim()) as Record<string, string>; } catch {
      return simWorldFailure(`expected release check evidence, observed ${releaseCheck.stdout}`, 'release check output was not JSON');
    }
    if (releaseEvidence.mainFromMirror !== releaseEvidence.expected || releaseEvidence.message !== 'RELEASE_REF_MISMATCH'
      || !releaseEvidence.expected || !releaseEvidence.observed || releaseEvidence.expected === releaseEvidence.observed) {
      return simWorldFailure(`expected RELEASE_REF_MISMATCH with expected=${releaseEvidence.expected} observed=${releaseEvidence.observed}, observed ${releaseCheck.stdout}`, 'release mismatch check did not name both commits');
    }
    ctx.recorder.event('release-ref-check', releaseEvidence);

    for (const [measured, failedStep, status] of [[false, 'pregate', 'RED'], [false, 'prepare', 'REFUSED'], [true, 'pregate', 'RED']] as const) {
      const root = join(ctx.universeRoot, measured ? 'measured' : `refused-${failedStep}`);
      mkdirSync(root, { recursive: true });
      const version = measured ? '0.4.29' : '0.4.28';
      const plan = { seatState: root, repo: root, instanceRoot: root, pregateHosts: ['sim-host'], railHqHost: null, cli: 'elanous' };
      let now = new Date(clock.rehearsalAt);
      const started: string[] = [];
      let rehearsal = true;
      const deps: ExecDeps = {
        now: () => now, stateRoot: root, mode: () => 'live', planOptions: plan,
        detect: async () => null,
        probes: { now: () => now, watch: async () => null, mtimeMs: () => null,
          readJson: path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } },
          readLines: () => [], cells: async () => [], idleSeats: async () => [], landedCount: async () => 0,
          handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null },
        start: (step, _cmd, logPath, rcPath) => {
          started.push(step.id);
          const failed = rehearsal && step.id === failedStep;
          writeFileSync(logPath, failed ? JSON.stringify({ status, failure: 'RELEASE_REF_MISMATCH', stages: measured ? ['focused'] : [] }) + '\n' : 'ok\n');
          writeFileSync(rcPath, failed ? '1\n' : '0\n');
          return 42;
        }, alive: () => false, post: () => 'sim-card',
      };
      createRehearsal(root, { version, clock }, now, plan);
      for (let i = 0; i < 30; i++) { await tickRelease(`${version}-rehearsal`, deps); now = new Date(now.getTime() + 60_000); }
      const receipt = JSON.parse(readFileSync(rehearsalReceiptPath(version, root), 'utf8')) as { productFailures: string[]; rehearsalFaults: string[] };
      ctx.recorder.event('rehearsal.receipt', { measured, ...receipt });
      if (receipt.productFailures.join(',') !== (measured ? 'pregate' : '') || receipt.rehearsalFaults.join(',') !== (measured ? '' : failedStep)) {
        return simWorldFailure(`measured=${measured} product=${receipt.productFailures} rehearsal=${receipt.rehearsalFaults}`, 'rehearsal classification incorrect');
      }
      rehearsal = false; started.length = 0; now = new Date(clock.cutAt);
      createRun(root, { version, quick: true, clock, notesFile: join(root, 'notes.md'), prepDir: join(root, 'prep') }, now, plan);
      for (let i = 0; i < 5; i++) { await tickRelease(version, deps); now = new Date(now.getTime() + 60_000); }
      const run = loadRun(root, version)!;
      ctx.recorder.event('rehearsal.cut', { measured, hardStop: run.hardStop, cutStarted: started.includes('cut') });
      if (measured ? run.hardStop?.step !== 'cut' || started.includes('cut') : run.hardStop !== null || !started.includes('cut')) {
        return simWorldFailure(`measured=${measured} stop=${run.hardStop?.step} started=${started}`, 'real cut verdict incorrect');
      }
    }
    return { ok: true, summary: 'Refused rehearsal warns; measured failure holds the cut.' };
  },
}];
