// HQ-WIDE-SEARCH-WATCH-LIVES — drives the real job-overrun-reaper + search_watch + absent-trigger predicate against fake devices in ctx.universeRoot.
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { Proc, Registration } from '../../../kit/reap/index.js';
import { parseKillOutput, singlePidKillScript, type SearchOverrunFinding } from '../../../kit/job-overrun/index.js';
import * as live from '../../../kit/job-overrun/live.js';
import { runOverrunNode, type OverrunIo } from '../../../kit/job-overrun/node.js';
import { evaluatePredicate, parsePredicate, type ConditionProbes } from '../../../loops/trigger-conditions.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-12-23T05:00:00Z');
const proc = (pid: number, ppid: number, pgid: number, ageSec: number, command: string): Proc =>
  ({ pid, ppid, pgid, ageMs: ageSec * 1000, cpu: 95, command });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HQ-WIDE-SEARCH-WATCH-LIVES',
    title: 'HQ-wide search watch kills orphaned grep/ugrep/rg/find after 90s, spares output receivers & narrow searches, alerts on 2 missed periods',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'job-overrun-sim');
      mkdirSync(root, { recursive: true });
      try {
        const policy = live.loadOverrunPolicy();
        const caps = live.liveCapResolver(policy);
        let procs: Proc[] = [
          // Orphaned HQ-wide searches > 90s with NO output receiver -> kill single PID only
          proc(5001, 1, 5000, 300, 'sleep 600'), // bystander sharing pgid 5000 with 5101: must survive!
          proc(5101, 1, 5000, 95, 'grep -rl foo ~/elanous-hq'),
          proc(5102, 1, 5102, 120, 'ELANOUS_SEAT=HAND-03 ugrep -rl bar /Users/op/elanous-hq'),
          proc(5103, 1, 5103, 91, 'rg pattern ~/elanous-hq/'),
          proc(5104, 1, 5104, 95, "find ~/elanous-hq -name '*.ts'"),
          // HQ-wide search > 90s WITH an active output receiver -> keep alive, notify instead
          proc(5201, 1, 5201, 180, 'grep -rl baz ~/elanous-hq'),
          // Narrow searches & young (<90s) HQ-wide search -> untouched
          proc(5301, 1, 5301, 300, 'grep -rn foo ~/elanous-hq/src/kit/job-overrun'),
          proc(5302, 1, 5302, 300, 'rg bar docs/conductor/SIMKIT.md'),
          proc(5303, 1, 5303, 89, 'grep -rl young ~/elanous-hq'),
          proc(5304, 1, 5304, 300, 'grep -r elanous-hq /tmp/narrow'),
          proc(5305, 1, 5305, 300, 'rg / /tmp/narrow'),
          proc(5306, 1, 5306, 300, 'find /tmp/narrow -name elanous-hq'),
        ];
        const receivers = new Set<number>([5201]);
        const killedPids: number[] = [];
        const raised: Array<{ key: string; owner: string; detail: string }> = [];
        const io: OverrunIo = {
          now: () => T0,
          policy: () => policy,
          capMin: caps,
          hosts: () => ({ hosts: [{ host: 'sim-hq', factor: policy.factorDefault, local: false }] }),
          snapshot: () => ({ host: 'sim-hq', reachable: true, procs: [...procs], registry: [] as Registration[] }),
          kill: () => ({ result: 'refused', term: false, kill: false, left: null, why: 'unexpected group kill' }),
          killSearch: (_h, f: SearchOverrunFinding) => {
            const script = singlePidKillScript(f, policy.termGraceSec, policy.cmdPrefixChars);
            if (!script.includes('kill -TERM "$p"') || script.includes(`-${f.pgid}`)) {
              return { result: 'kill-failed', term: false, kill: false, left: 1, why: 'expected single-pid kill script' };
            }
            killedPids.push(f.pid);
            procs = procs.filter((p) => p.pid !== f.pid);
            return parseKillOutput('TERM\nLEFT=0\n');
          },
          hasOutputReceiver: (_h, pid) => receivers.has(pid),
          raise: (input) => { raised.push({ key: input.key, owner: input.owner, detail: input.detail }); return 'opened'; },
          self: () => new Set([1]),
        };

        const observe = runOverrunNode({ nodeInput: { operation: 'observe' }, input: { vars: { stateRoot: root } } }, io);
        const reap = runOverrunNode({ nodeInput: { operation: 'reap' }, input: { vars: { stateRoot: root } }, outputs: { observe } }, io);
        const verify = runOverrunNode({ nodeInput: { operation: 'verify' }, input: { vars: { stateRoot: root } }, outputs: { observe } }, io);
        const record = runOverrunNode({ nodeInput: { operation: 'record' }, input: { vars: { stateRoot: root } }, outputs: { observe } }, io);
        ctx.recorder.event('sup:hq-wide-search-watch-pass', { observe, reap, verify, record, killedPids, raised });

        // Check periodic trigger + 2 missed periods alert using real trigger YAMLs and evaluatePredicate
        const reaperTrigger = parseYaml(readFileSync(join(REPO, 'graphs/triggers/job-overrun-reaper.yaml'), 'utf8')) as {
          loop: { trigger: { cron: string } };
        };
        const absentTrigger = parseYaml(readFileSync(join(REPO, 'graphs/triggers/job-overrun-reaper-absent.yaml'), 'utf8')) as {
          loop: { trigger: { condition: { predicate: unknown } } };
        };
        const pred = parsePredicate(absentTrigger.loop.trigger.condition.predicate, 'job-overrun-reaper-absent');
        const lastPassFile = live.lastPassPath(root);
        writeFileSync(lastPassFile, '{"at":"2026-12-23T05:00:00Z"}\n');
        const makeProbes = (nowMs: number): ConditionProbes => ({
          now: () => new Date(nowMs),
          watch: async () => null,
          mtimeMs: (p) => (p === lastPassFile ? T0 : null),
          readJson: () => null,
          readLines: () => [],
          cells: async () => [],
          idleSeats: async () => [],
          landedCount: async () => 0,
          handsUpCount: async () => 0,
          publishedVersions: async () => [],
          installedVersion: async () => null,
        });
        const memo: Record<string, unknown> = {};
        const evalOpts = { memo, sinceIso: new Date(T0).toISOString(), expand: (p: string) => p.replaceAll('{stateRoot}', root) };
        const afterOnePeriod = await evaluatePredicate(pred, makeProbes(T0 + 60_000), evalOpts);
        const afterTwoPeriods = await evaluatePredicate(pred, makeProbes(T0 + 120_000), evalOpts);
        utimesSync(lastPassFile, new Date(T0), new Date(T0));

        // Probe /proc pipe receiver check against a fake /proc tree with an unreadable /proc/<other>/fd
        const fakeProc = join(root, 'fake-proc');
        const unreadableFd = join(fakeProc, '200', 'fd');
        let procCheckOk = false;
        try {
          mkdirSync(join(fakeProc, '100', 'fd'), { recursive: true });
          symlinkSync('pipe:[99999]', join(fakeProc, '100', 'fd', '1'));
          mkdirSync(unreadableFd, { recursive: true });
          const localHost = { host: 'sim-hq', factor: policy.factorDefault, local: true };
          const emptyReadable = live.liveHasOutputReceiver(localHost, 100, fakeProc);
          chmodSync(unreadableFd, 0o000);
          const unreadableResult = process.getuid?.() === 0 ? true : live.liveHasOutputReceiver(localHost, 100, fakeProc);
          procCheckOk = emptyReadable === false && unreadableResult === true;
        } finally {
          try { chmodSync(unreadableFd, 0o755); } catch { /* ignore */ }
        }

        const checks: Array<[string, boolean]> = [
          ['orphaned HQ-wide grep/ugrep/rg/find >90s killed (single PIDs 5101,5102,5103,5104)',
            killedPids.slice().sort().join(',') === '5101,5102,5103,5104' && verify.verified === 4 && verify.outcome === 'ok'],
          ['bystander sharing pgid 5000 with orphaned grep survives', procs.some((p) => p.pid === 5001)],
          ['seat notified with index path after kill',
            raised.some((r) => r.key === 'job-overrun:search-reaped:sim-hq:5102' && r.owner === 'HAND-03' && r.detail.includes('docs/_index.md'))],
          ['search with active output receiver is NOT killed and notifies',
            procs.some((p) => p.pid === 5201) && !killedPids.includes(5201)
            && raised.some((r) => r.key === 'job-overrun:search-active:sim-hq:5201' && r.detail.includes('has an active output receiver'))],
          ['narrow searches & <90s HQ-wide search untouched',
            [5301, 5302, 5303, 5304, 5305, 5306].every((pid) => procs.some((p) => p.pid === pid) && !killedPids.includes(pid))],
          ['periodic trigger runs every minute and alerts when 2 periods are missed',
            reaperTrigger.loop.trigger.cron === '* * * * *' && afterOnePeriod.met === false && afterTwoPeriods.met === true],
          ['incomplete /proc pipe scan (unreadable fd dir) stays unknown/safe (not NO_RECEIVER)', procCheckOk],
        ];
        const failed = checks.filter(([, ok]) => !ok).map(([label]) => label);
        return failed.length ? { ok: false, diff: `HQ-WIDE-SEARCH-WATCH-LIVES failed: ${failed.join('; ')}` } : { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
