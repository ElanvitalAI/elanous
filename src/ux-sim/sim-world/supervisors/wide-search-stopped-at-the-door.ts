// WIDE-SEARCH-STOPPED-AT-THE-DOOR — drives dispatchBash, dispatchRunShell, and job-overrun-reaper against fake devices in ctx.universeRoot.
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Proc, Registration } from '../../../kit/reap/index.js';
import { parseKillOutput, singlePidKillScript, type SearchOverrunFinding } from '../../../kit/job-overrun/index.js';
import * as live from '../../../kit/job-overrun/live.js';
import { runOverrunNode, type OverrunIo } from '../../../kit/job-overrun/node.js';
import { dispatchBash } from '../../../skills/tools/index.js';
import { dispatchRunShell } from '../../../skills/tools/shell.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-25T06:00:00Z');
const proc = (pid: number, ppid: number, pgid: number, ageSec: number, command: string): Proc =>
  ({ pid, ppid, pgid, ageMs: ageSec * 1000, cpu: 95, command });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIDE-SEARCH-STOPPED-AT-THE-DOOR',
    title: 'Refuse HQ-wide/state/home searches at the shell door with alternatives, and reap orphaned searches under bash -s after 90s only when no readers remain',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'wide-search-sim');
      const workDir = join(root, 'work');
      const narrowDir = join(workDir, 'narrow');
      mkdirSync(narrowDir, { recursive: true });
      writeFileSync(join(narrowDir, 'file.txt'), 'needle\n');

      const fakeProc = join(root, 'fake-proc');
      const unreadableFd = join(fakeProc, '200', 'fd');
      mkdirSync(join(fakeProc, '5009', 'fd'), { recursive: true });
      symlinkSync('pipe:[88888]', join(fakeProc, '5009', 'fd', '1'));
      mkdirSync(unreadableFd, { recursive: true });

      const failures: string[] = [], homeBefore = process.env.HOME, roleBefore = process.env.ELANOUS_HOST_ROLE, home = '~';
      try {
        // 0. A customer's computer: the home folder has no headquarters folder, and the same searches run.
        const customer = join(root, 'customer'); mkdirSync(customer); writeFileSync(join(customer, 'thesis.txt'), 'needle\n');
        process.env.HOME = customer; delete process.env.ELANOUS_HOST_ROLE;
        const theirs = [await dispatchBash({ command: `find ${home} -name "thesis.txt"` }, { cwd: workDir }), await dispatchBash({ command: 'grep -rn needle ~' }, { cwd: workDir }),
          await dispatchRunShell({ command: ['grep', '-rn', 'needle', customer], cwd: workDir })];
        if (!theirs.every(r => r.exitCode === 0 && r.stdout.includes('thesis.txt'))) failures.push(`a customer's own search was refused: ${theirs.map(r => `${r.exitCode} ${r.stderr}`).join(' | ')}`);

        // The machine that is named as headquarters is, also without the folder.
        process.env.ELANOUS_HOST_ROLE = 'hq';
        const named = [await dispatchBash({ command: 'grep -rn needle ~' }, { cwd: workDir }), await dispatchRunShell({ command: ['grep', '-rn', 'needle', customer], cwd: workDir })];
        delete process.env.ELANOUS_HOST_ROLE;
        if (!named.every(r => r.stderr.includes('WIDE-SEARCH-TRAP'))) failures.push(`the named headquarters let a wide search through: ${named.map(r => r.exitCode).join(' ')}`);

        const hqHome = join(root, 'hq-home'); mkdirSync(join(hqHome, 'elanous-hq'), { recursive: true });
        process.env.HOME = hqHome;
        const top = await dispatchBash({ command: `find ${home} -maxdepth 1` }, { cwd: workDir });
        if (top.exitCode !== 0 || !top.stdout.includes('elanous-hq')) failures.push(`a look at the top level was refused: ${top.stderr}`);
        // 1. Door check: HQ-wide / state / home searches refused before spawn with alternative command; narrow search succeeds
        const bashHq = await dispatchBash({ command: 'rg -n hold-123 ~/elanous-hq' }, { cwd: workDir });
        const bashState = await dispatchBash({ command: 'find ~/.elanous -name "*.json"' }, { cwd: workDir });
        const runShellHome = await dispatchRunShell({ command: ['grep', '-rn', 'hold', '/Users/op'], cwd: workDir });
        const bashNarrow = await dispatchBash({ command: 'rg -n needle narrow/file.txt' }, { cwd: workDir });

        if (bashHq.exitCode !== 1 || !bashHq.stderr.includes('WIDE-SEARCH-TRAP') || !bashHq.stderr.includes('git grep')) {
          failures.push(`bash HQ-wide refusal mismatch: exit=${bashHq.exitCode} stderr=${bashHq.stderr}`);
        }
        if (bashState.exitCode !== 1 || !bashState.stderr.includes('WIDE-SEARCH-TRAP') || !bashState.stderr.includes('git ls-files')) {
          failures.push(`bash state-dir refusal mismatch: exit=${bashState.exitCode} stderr=${bashState.stderr}`);
        }
        if (runShellHome.outcome !== 'denied' || !runShellHome.output.includes('WIDE-SEARCH-TRAP') || !runShellHome.output.includes('git grep')) {
          failures.push(`RunShell home-dir refusal mismatch: outcome=${runShellHome.outcome} output=${runShellHome.output}`);
        }
        const pipe = await dispatchBash({ command: 'printf "needle\\n" | rg needle' }, { cwd: join(hqHome, 'elanous-hq') });
        if (pipe.exitCode !== 0 || !pipe.stdout.includes('needle')) failures.push(`a search that reads a pipe was refused: ${pipe.stderr}`);
        if (bashNarrow.exitCode !== 0 || !bashNarrow.stdout.includes('needle')) {
          failures.push(`narrow search should succeed: exit=${bashNarrow.exitCode} stdout=${bashNarrow.stdout}`);
        }

        // 2 & 3. Overrun watch: state & home searches under orphaned bash -s reaped (single PID) after 90s when no reader;
        // readers present or uncertain reader status remain running.
        const policy = live.loadOverrunPolicy();
        const caps = live.liveCapResolver(policy);
        const localHost = { host: 'sim-hq', factor: policy.factorDefault, local: true };

        let procs: Proc[] = [
          proc(5000, 1, 5000, 300, 'sleep 600'), // bystander sharing pgid 5000 with 5002
          proc(5001, 1, 5001, 120, 'bash -s'), // orphaned bash -s shell (must NOT be killed)
          proc(5002, 5001, 5000, 95, 'rg hold ~/.elanous'), // state-dir under orphaned bash -s, >90s, no reader -> kill 5002 only
          proc(5003, 1, 5003, 95, 'find /Users/op -name "*.log"'), // home-dir, >90s, no reader -> kill 5003 only
          proc(5004, 1, 5004, 89, 'rg hold ~/.elanous'), // <90s -> keep
          proc(5005, 1, 5005, 200, 'bun run seat'), // live non-shell launcher
          proc(5006, 5005, 5006, 120, 'bash -s'), // bash -s with live launcher
          proc(5007, 5006, 5007, 95, 'rg hold ~/elanous-hq'), // launcher alive -> keep
          proc(5008, 1, 5008, 120, 'grep -rl hold ~/.elanous'), // active reader -> keep
          proc(5009, 1, 5009, 120, 'rg hold /home/alice'), // uncertain reader (/proc fd unreadable) -> keep
          proc(5010, 1, 5010, 300, '/bin/bash /Users/op/bin/nightly-sweep.sh'), // a script that launchd started
          proc(5011, 5010, 5010, 95, 'find /Users/op -name core'), // its own search -> keep
        ];

        let uncertainReceiverCheck = false;
        if (process.getuid?.() !== 0) {
          chmodSync(unreadableFd, 0o000);
          uncertainReceiverCheck = live.liveHasOutputReceiver(localHost, 5009, fakeProc);
        } else {
          uncertainReceiverCheck = true;
        }

        const killedPids: number[] = [];
        const io: OverrunIo = {
          now: () => T0,
          policy: () => policy,
          capMin: caps,
          hosts: () => ({ hosts: [{ host: 'sim-hq', factor: policy.factorDefault, local: false }] }),
          snapshot: () => ({ host: 'sim-hq', reachable: true, procs: [...procs], registry: [] as Registration[] }),
          kill: () => ({ result: 'refused', term: false, kill: false, left: null, why: 'unexpected group kill' }),
          killSearch: (_h, f: SearchOverrunFinding) => {
            const script = singlePidKillScript(f, policy.termGraceSec, policy.cmdPrefixChars);
            if (!script.includes('kill -TERM "$p"') || script.includes(`-${f.pgid}`) || !script.includes('sh|bash|zsh|dash|ksh')) {
              return { result: 'kill-failed', term: false, kill: false, left: 1, why: 'expected single-pid kill script with shell-ancestor check' };
            }
            killedPids.push(f.pid);
            procs = procs.filter((p) => p.pid !== f.pid);
            return parseKillOutput('TERM\nLEFT=0\n');
          },
          hasOutputReceiver: (_h, pid) => pid === 5008 || (pid === 5009 && uncertainReceiverCheck),
          raise: () => 'opened',
          self: () => new Set([1]),
        };

        const observe = runOverrunNode({ nodeInput: { operation: 'observe' }, input: { vars: { stateRoot: root } } }, io);
        const reap = runOverrunNode({ nodeInput: { operation: 'reap' }, input: { vars: { stateRoot: root } }, outputs: { observe } }, io);
        const verify = runOverrunNode({ nodeInput: { operation: 'verify' }, input: { vars: { stateRoot: root } }, outputs: { observe } }, io);
        const record = runOverrunNode({ nodeInput: { operation: 'record' }, input: { vars: { stateRoot: root } }, outputs: { observe } }, io);

        const sortedKilled = [...killedPids].sort((a, b) => a - b);
        if (JSON.stringify(sortedKilled) !== '[5002,5003]') {
          failures.push(`expected killedPids=[5002,5003], got ${JSON.stringify(sortedKilled)}`);
        }
        const surviving = new Set(procs.map((p) => p.pid));
        for (const mustSurvive of [5000, 5001, 5004, 5005, 5006, 5007, 5008, 5009, 5010, 5011]) {
          if (!surviving.has(mustSurvive)) failures.push(`pid ${mustSurvive} must survive`);
        }
        if (observe.search_overruns !== 2 || observe.search_active !== 2) {
          failures.push(`unexpected observe counts: ${JSON.stringify(observe)}`);
        }
        if (reap.reaped !== 2 || verify.outcome !== 'ok' || verify.verified !== 2 || record.outcome !== 'ok') {
          failures.push(`unexpected reap/verify/record: ${JSON.stringify({ reap, verify, record })}`);
        }

        ctx.recorder.event('simkit.metric', { tasks: 3, completed: failures.length === 0 ? 3 : 0, hints: 0, calls: 8, timeMs: 100 });
        ctx.recorder.event('sup:wide-search-stopped-at-the-door', { killedPids: sortedKilled, uncertainReceiverCheck });

        if (failures.length > 0) {
          const msg = failures.join('; ');
          return simWorldFailure(msg, msg);
        }
        return { ok: true };
      } finally {
        if (homeBefore === undefined) delete process.env.HOME; else process.env.HOME = homeBefore;
        if (roleBefore === undefined) delete process.env.ELANOUS_HOST_ROLE; else process.env.ELANOUS_HOST_ROLE = roleBefore;
        try { chmodSync(unreadableFd, 0o755); } catch { /* ignore */ }
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
