import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRun, loadRun, markDone, readLedger, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

const VERSION_NODE = fileURLToPath(new URL('../../../../scripts/release-loop/version-node.ts', import.meta.url));
const FAKE_BUN = `#!/bin/sh
case "$1" in
  scripts/release-loop/version-node.ts)
    shift
    exec "$SIM_REAL_BUN" "$SIM_VERSION_NODE" "$@"
    ;;
  install) exit 0 ;;
  bin/elanous.mjs)
    if [ "$2" = pr ] && [ "$3" = land ]; then
      for arg in "$@"; do
        if [ "$arg" = --hold ]; then
          echo 'Injected pr land --hold write failure' >&2
          exit 1
        fi
      done
    fi
    ;;
esac
echo 'Unexpected command at the fake landing device' >&2
exit 2
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-DEV-BUMP-HARD',
  title: 'Dev-bump land failure hard-stops the release and wakes its owner',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'cut');
    const remote = join(root, 'origin.git');
    const bin = join(root, 'bin');
    for (const dir of [repo, bin]) mkdirSync(dir, { recursive: true });
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      TMPDIR: root,
      VERSION_NODE_TEST_ROOT: root,
      RELEASE_DEV_BUMP_QUEUE: join(root, 'absent-train.queue'),
      SIM_REAL_BUN: process.execPath,
      SIM_VERSION_NODE: VERSION_NODE,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'Simulation',
      GIT_AUTHOR_EMAIL: 'sim@example.test',
      GIT_COMMITTER_NAME: 'Simulation',
      GIT_COMMITTER_EMAIL: 'sim@example.test',
    };
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
    git('init', '--bare', '--initial-branch=main', remote);
    git('init', '--initial-branch=main');
    git('remote', 'add', 'origin', remote);
    writeFileSync(join(repo, 'package.json'), '{ "name": "elanous", "version": "0.4.7-dev.0" }\n');
    writeFileSync(join(repo, 'bun.lock'), '{"workspaces":{"":{"name":"elanous","version":"0.4.7-dev.0","dependencies":{}}}}\n');
    git('add', 'package.json', 'bun.lock');
    git('commit', '-m', 'Seed release cut');
    git('push', 'origin', 'main');
    const cut = git('rev-parse', 'HEAD');
    writeFileSync(join(root, 'cut.sha'), `${cut}\n`);
    writeFileSync(join(bin, 'bun'), FAKE_BUN, { mode: 0o755 });

    const version = '0.4.7';
    let now = new Date('2026-12-07T01:00:00Z');
    createRun(root, {
      version, quick: true,
      clock: { rehearsalAt: '2026-12-07T00:00:00Z', cutAt: now.toISOString(), publishAt: '2026-12-07T03:00:00Z' },
      notesFile: join(root, 'notes.md'), prepDir: join(root, 'prep'),
    }, now);
    markDone(root, version, 'cut', 'REL', cut, now);
    markDone(root, version, 'cut-push', 'REL', cut, now);

    const mail: Array<{ to: string; kind: string; body: string }> = [];
    const planOptions = { repo, worktree: repo, instanceRoot: root, seatState: root, pregateHosts: ['sim'] };
    let pid = 100;
    let transcript = '';
    const deps: ExecDeps = {
      stateRoot: root,
      now: () => now,
      mode: () => 'live',
      planOptions,
      probes: {
        now: () => now, watch: async () => null, mtimeMs: () => null,
        readJson: () => ({ ok: true, sha: cut }), readLines: () => [],
        cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
        publishedVersions: async () => [], installedVersion: async () => null,
      },
      readNextNotes: () => '## What you get\nA release benefit\n',
      detect: async () => null,
      alive: () => false,
      start(step, command, logPath, rcPath) {
        if (step.id === 'dev-bump') {
          const result = spawnSync('/bin/sh', ['-c', command], { env, encoding: 'utf8' });
          transcript = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
          writeFileSync(logPath, transcript);
          writeFileSync(rcPath, `${result.status ?? -1}\n`);
        } else {
          writeFileSync(logPath, 'Simulated release device\n');
          writeFileSync(rcPath, '0\n');
        }
        return ++pid;
      },
      post(to, kind, body) {
        mail.push({ to, kind, body });
        return `sim-mail-${mail.length}`;
      },
    };
    // Tick beyond the publish window so that cleanup has drained and premature completion is observable.
    for (const time of ['01:00', '01:01', '01:02', '03:01', '03:02']) {
      now = new Date(`2026-12-07T${time}:00Z`);
      await tickRelease(version, deps);
    }

    const state = loadRun(root, version)!;
    const rows = readLedger(root, version);
    const observed = {
      holdFailed: transcript.includes('dev-bump pr land --hold failed (rc=1')
        && transcript.includes('Injected pr land --hold write failure'),
      exit: state.steps['dev-bump']?.exit,
      status: state.steps['dev-bump']?.status,
      stopStep: state.hardStop?.step,
      stopReason: state.hardStop?.reason,
      cleanup: state.steps['traffic-restore']?.status,
      done: state.done === true,
      finished: rows.some(row => row.kind === 'finished'),
      ownerNotified: mail.some(message => message.to === 'REL' && message.kind === 'request'
        && message.body.includes('[release graph NO-GO · 0.4.7] dev-bump: dev-bump exited 1')),
    };
    ctx.recorder.event('dev-bump.failure', observed);
    const ok = observed.holdFailed && observed.exit === 1 && observed.status === 'failed'
      && observed.stopStep === 'dev-bump' && observed.stopReason === 'dev-bump exited 1'
      && observed.cleanup === 'done' && !observed.done && !observed.finished && observed.ownerNotified;
    return ok ? { ok: true } : {
      ok: false,
      reason: 'Expected a dev-bump exit 1, a hard stop without completion, and a release owner notification',
      diff: `${JSON.stringify(observed)}\n${transcript}`,
    };
  },
}];
