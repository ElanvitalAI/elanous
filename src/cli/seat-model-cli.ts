// SEAT-MODEL-DESIRED — `eln seat model <SEAT> [model-id] [--reason <text>]`: the outside door to a seat's brain model.
//   eln seat model OP claude:claude-opus-5-5 --reason "ACP Claude trial"   → world ledger desired · wakes a live seat
//   eln seat model OP                                                     → desired vs observed (and the seat's reason)
// The ledger is the truth (src/seat/seat-model-desired.ts); the pty wake only tells a live, idle seat to converge now —
// a busy seat converges at its turn boundary, an offline seat at its next start.
import type { Command } from 'commander';

export interface SeatModelCliDeps {
  readonly out?: (line: string) => void;
  readonly setExitCode?: (code: number) => void;
  readonly stateRoot?: string;
  /** The calling seat (default callerSeat: ELANOUS_TRACK → ELANOUS_SEAT → seats/<SEAT> cwd); null = a person at a terminal. */
  readonly caller?: () => string | null;
  /** Wake a live seat TUI (default: the seat-model pty request). Returns a one-line outcome. */
  readonly wake?: (seat: string, selection: { provider: string; model: string }, caller: string) => Promise<string>;
}

async function defaultWake(seat: string, selection: { provider: string; model: string }, caller: string): Promise<string> {
  const [{ runSeatProvider }, { listPtyManifestRows }, { requestRemotePtyControl }] = await Promise.all([
    import('./seat-control-cli.js'), import('../pty-shell/pty-manifest.js'), import('../pty-shell/pty-control-ipc.js'),
  ]);
  const result = await runSeatProvider(seat, selection.provider, selection.model, {
    sender: () => caller,
    rows: listPtyManifestRows,
    send: (id, action, payload, options) => requestRemotePtyControl(id, action, payload, options),
  });
  if (result.status === 'success') {
    return result.reason === 'deferred-until-turn-boundary' ? 'seat is busy — applies at its turn boundary' : 'applied now (seat idle)';
  }
  if (result.reason === 'seat-not-running') return 'seat is not running — applies at its next start';
  return `no live wake (${result.reason ?? result.status}) — applies at its next turn`;
}

export async function runSeatModelCommand(rawSeat: string, model: string | undefined, opts: { reason?: string }, deps: SeatModelCliDeps = {}): Promise<void> {
  const out = deps.out ?? ((line: string) => console.log(line));
  const setExitCode = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
  const seat = rawSeat.trim().toUpperCase();
  const lib = await import('../seat/seat-model-desired.js');
  if (!lib.SEAT_ID_RE.test(seat)) { out(`seat model: "${rawSeat}" is not a seat id`); setExitCode(2); return; }
  const stateRoot = deps.stateRoot ?? (await import('../autopilot/state-paths.js')).elanousStateRoot();
  if (model === undefined) {
    const view = lib.readSeatModelView(stateRoot, seat);
    for (const line of lib.formatSeatModelView(view)) out(line);
    return;
  }
  const caller = (deps.caller ?? (() => (require('../kit/mail-route/sender.js') as typeof import('../kit/mail-route/sender.js')).callerSeat()))();
  const by = lib.seatModelWriter(caller);
  if (!by) { out(`seat model: ${caller} may not set a seat's model — OP, GUARDIAN or KING only`); setExitCode(1); return; }
  const written = lib.writeSeatModelDesired({ stateRoot, seat, model, by, ...(opts.reason ? { reason: opts.reason } : {}) });
  if (!written.ok) { out(`seat model refused (${written.code}): ${written.message}`); setExitCode(1); return; }
  const { row, choice } = written;
  if (written.actorCreated) out(`world actor ${seat} registered (kind=seat role=${lib.seatActorRole(seat)})`);
  if (written.keyIssued) out(`world writer key issued for ${by}`);
  out(`${seat} desired model = ${choice.id} (${choice.family} · ${choice.billing}) · rev ${row.revision} · by ${row.writtenBy}${row.reason ? ` · ${row.reason}` : ''}`);
  let wake = 'no live wake — applies at its next turn';
  if (caller) {
    try { wake = await (deps.wake ?? defaultWake)(seat, choice.selection, caller); }
    catch (error) { wake = `wake failed (${error instanceof Error ? error.message : String(error)}) — applies at its next turn`; }
  }
  out(`wake: ${wake}`);
  out(`check: eln seat model ${seat}`);
}

export function registerSeatModelCommand(seatCmd: Command, deps: SeatModelCliDeps = {}): void {
  seatCmd.command('model <seat> [model]')
    .description("A seat's brain model in the world ledger — set it (applies at the seat's next turn boundary, context kept) or show desired vs observed")
    .option('--reason <text>', 'why (recorded in the ledger with who and when)')
    .action(async (seat: string, model: string | undefined, opts: { reason?: string }) => {
      try { await runSeatModelCommand(seat, model, opts, deps); }
      catch (error) {
        (deps.out ?? console.error)(`seat model failed: ${error instanceof Error ? error.message : String(error)}`);
        (deps.setExitCode ?? ((c: number) => { process.exitCode = c; }))(1);
      }
    });
}
