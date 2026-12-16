// HOST-HEALTH-WINDOWS-PROBE (12-16): the guardian's self-probe sent `ssh <host> true` — cmd.exe has no `true` (rc 1), so a Windows
// host once down never answered ssh ok, and a down row with an empty reason was held as «down for another reason». This scene drives
// the real health tick (hostHealthTick · selfProbe · judgeHostHealth) against a cmd.exe ssh stub and a test ledger.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  hostHealthTick, loadHostObservationPolicy, recordHostObservations, selfProbe, type HostHealthRow,
} from '../../../kit/host-liveness/observations.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

/** cmd.exe over OpenSSH: `true` is not a command (rc 1) · `exit 0` answers 0. */
const cmdExe = ((_cmd: string, args: string[]) => (args.at(-1) === 'exit 0'
  ? { status: 0, stderr: '' }
  : { status: 1, stderr: "'true' is not recognized as an internal or external command" })) as never;

function observeRecovery(reason: string | null) {
  const p = loadHostObservationPolicy();
  const dir = mkdtempSync(join(tmpdir(), 'host-health-win-'));
  try {
    const ledger = join(dir, 'events.jsonl'); writeFileSync(ledger, '');
    let health = 'down'; const writes: string[] = [];
    const t0 = Date.parse('2026-12-16T20:00:00.000Z');
    const tick = (min: number) => hostHealthTick({
      now: new Date(t0 + min * 60_000), policy: p,
      rows: (): HostHealthRow[] => [{ host: 'winsim', health, reason, hq: false }],
      events: () => readResourceLedger(ledger) as readonly { event: string }[],
      probe: (h: string) => selfProbe(h, p, new Date(t0 + min * 60_000), { tailnet: () => 'online', ssh: cmdExe }),
      record: rows => { recordHostObservations(rows as never, ledger); },
      write: (h, to) => { writes.push(`${h}→${to}`); health = to; return health; },
    });
    const first = tick(0); const second = tick(5);
    return { probed: first.probed.includes('winsim') && second.probed.includes('winsim'), writes, health };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HOST-HEALTH-WINDOWS-PROBE-PROOF',
  title: 'C1 E1 U1 — a cmd.exe host down with an empty reason recovers in two probe ticks · a named disk down stays held',
  async run(ctx) {
    const empty = observeRecovery(null);
    const blank = observeRecovery('  ');
    const disk = observeRecovery('maintenance — disk full');
    const observed = {
      emptyReady: empty.probed && empty.health === 'ready' && empty.writes.join(',') === 'winsim→ready',
      blankReady: blank.health === 'ready',
      diskHeld: disk.health === 'down' && disk.writes.length === 0,
    };
    ctx.recorder.event('host-health.windows-probe', observed);
    return Object.values(observed).every(Boolean) ? { ok: true }
      : { ok: false, reason: 'windows probe recovery mismatch', diff: JSON.stringify({ observed, empty, blank, disk }) };
  },
}];
