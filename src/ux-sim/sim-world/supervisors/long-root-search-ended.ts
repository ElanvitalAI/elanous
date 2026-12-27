// LONG-ROOT-SEARCH-ENDED — drives the real job-overrun-reaper search_watch path against fake devices in ctx.universeRoot.
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Proc, Registration } from '../../../kit/reap/index.js';
import { parseKillOutput, singlePidKillScript, type SearchOverrunFinding } from '../../../kit/job-overrun/index.js';
import * as live from '../../../kit/job-overrun/live.js';
import { runOverrunNode, type OverrunIo } from '../../../kit/job-overrun/node.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-23T11:42:00Z');
const proc = (
  pid: number,
  ppid: number,
  pgid: number,
  ageSec: number,
  command: string,
  extra: Partial<Pick<Proc, 'cwd' | 'tty'>> = {},
): Proc => ({ pid, ppid, pgid, ageMs: ageSec * 1000, cpu: 92, command, ...extra });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LONG-ROOT-SEARCH-ENDED',
    title: 'End orphaned home/HQ root find and rg searches after 90s (no reader) or 5m (with reader) by exact PID with reason',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'long-root-search-sim');
      mkdirSync(root, { recursive: true });
      try {
        const policy = live.loadOverrunPolicy();
        const caps = live.liveCapResolver(policy);
        let procs: Proc[] = [
          // Bystander sharing pgid 6000 with 6101 (must survive single-PID kill)
          proc(6001, 1, 6000, 1500, 'sleep 3600'),
          // U1: 12-23 synthetic incident — orphaned find over home root for 20m (1200s) without output reader -> kill 6101
          proc(6101, 1, 6000, 1200, "find /home/ubuntu -name '*.log'"),
          // C1: orphaned rg over HQ root >90s without output reader -> kill 6102
          proc(6102, 1, 6102, 95, 'ELANOUS_SEAT=HAND-07 rg pattern ~/elanous-hq'),
          // C1: orphaned find . with cwd at HQ root >90s without output reader -> kill 6103
          proc(6103, 1, 6103, 95, 'find . -name foo', { cwd: '/Users/op/elanous-hq' }),
          // E1: search WITH active output reader under 5m (180s) -> keep alive (search-active)
          proc(6201, 1, 6201, 180, ['find', '~', "-name '*.ts'"].join(' ')),
          // E1: search WITH active output reader over 5m (305s) -> kill 6202
          proc(6202, 1, 6202, 305, 'rg needle /Users/op'),
          // E2: director interactive terminal command (live -zsh parent, and tty-attached) -> untouched even >5m
          proc(6300, 1, 6300, 3600, '-zsh'),
          proc(6301, 6300, 6301, 600, ['find', '~', "-name '*.md'"].join(' ')),
          proc(6302, 1, 6302, 600, 'rg foo /Users/op', { tty: 'pts/0' }),
          // E2: unknown launcher (ppid > 1 missing from snapshot, or ppid 0) -> untouched even >5m
          proc(6303, 9999, 6303, 600, "find /Users/op -name '*.db'"),
          proc(6304, 0, 6304, 600, 'rg bar ~'),
          // E3: narrow directory searches -> untouched even at 1200s
          proc(6401, 1, 6401, 1200, "find ~/elanous-hq/src/kit -name '*.ts'"),
          proc(6402, 1, 6402, 1200, 'rg bar docs/conductor/SIMKIT.md'),
        ];
        const receivers = new Set<number>([6201, 6202]);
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
            if (!script.includes('kill -TERM "$p"') || !script.includes('REFUSED unknown parent') || script.includes(`-${f.pgid}`)) {
              return { result: 'kill-failed', term: false, kill: false, left: 1, why: 'expected hardened single-pid kill script' };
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
        const ledger = live.readLedger(root);
        ctx.recorder.event('sup:long-root-search-pass', { observe, reap, verify, record, killedPids, ledger });

        const reapedRows = ledger.filter((r) => r.verdict === 'reaped');
        const hasPidAndReason = (pid: number, reasonToken: string): boolean =>
          reapedRows.some((r) => r.pid === pid && typeof r.why === 'string' && r.why.includes(reasonToken));

        const checks: Array<[string, boolean]> = [
          [
            'C1+policy: policy stores 90s (no reader) and 300s (with reader) limits',
            policy.searchWatch?.maxAgeSec === 90 && policy.searchWatch?.maxAgeWithReceiverSec === 300,
          ],
          [
            'C1+U1: orphaned home/HQ root find and rg past 90s killed by exact PID only (6101, 6102, 6103), bystander 6001 survives',
            killedPids.includes(6101) && killedPids.includes(6102) && killedPids.includes(6103)
              && procs.some((p) => p.pid === 6001) && verify.outcome === 'ok',
          ],
          [
            'C1: every termination records exact PID and reason in ledger and incident',
            hasPidAndReason(6101, '90s') && hasPidAndReason(6102, '90s') && hasPidAndReason(6103, '90s')
              && hasPidAndReason(6202, '300s')
              && raised.some((r) => r.key === 'job-overrun:search-reaped:sim-hq:6101' && r.detail.includes('90s')),
          ],
          [
            'E1: search with output reader spared at 180s (6201) and ended after 5m at 305s (6202)',
            procs.some((p) => p.pid === 6201) && !killedPids.includes(6201)
              && killedPids.includes(6202)
              && killedPids.slice().sort().join(',') === '6101,6102,6103,6202',
          ],
          [
            'E2: director terminal commands (6301, 6302) and unknown-launcher searches (6303, 6304) untouched',
            [6301, 6302, 6303, 6304].every((pid) => procs.some((p) => p.pid === pid) && !killedPids.includes(pid)),
          ],
          [
            'E3: narrow directory searches (6401, 6402) untouched even at 1200s',
            [6401, 6402].every((pid) => procs.some((p) => p.pid === pid) && !killedPids.includes(pid)),
          ],
        ];
        ctx.recorder.event('simkit.metric', {
          tasks: checks.length,
          completed: checks.filter(([, ok]) => ok).length,
          hints: 0,
          calls: 4,
          costUsd: 0,
        });
        const failed = checks.filter(([, ok]) => !ok).map(([label]) => label);
        return failed.length ? { ok: false, diff: `LONG-ROOT-SEARCH-ENDED failed: ${failed.join('; ')}` } : { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
