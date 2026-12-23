// A deliberately partial reset: only the Codex class setup is handled here.
// Other session state must not be reported as clean until it has its own cleanup.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { codexClassStatePath, codexConfigPath, codexEnvPath, localCodexDeps, undoClassLlm, type CodexSetupDeps } from '../kit/compute-grant/codex-setup.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { deviceSeatsFile, seatsFile } from '../kit/compute-grant/seat-state.js';
import { releaseClassSeat } from '../kit/compute-grant/cli.js';
import { inspectClassSession } from './class-session-inspection.js';

interface ResetSeats { seatsPath: string; additionalSeatsPaths?: string[]; fetch?: (url: string, init?: RequestInit) => Promise<Response> }

/** Never turn corrupt or unreadable seat state into an empty list during a destructive operation. */
function seatIds(path: string): string[] {
  let text: string;
  try { text = readFileSync(path, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const state = JSON.parse(text);
  if (!state || !Array.isArray(state.seats) || (state.pending !== undefined && !Array.isArray(state.pending)) || state.pending?.length) throw new Error('invalid or pending seat state');
  for (const seat of state.seats) {
    if (!seat || !['seat', 'grant', 'token', 'relay'].every(k => typeof seat[k] === 'string' && seat[k]) || !Array.isArray(seat.jobs)) throw new Error('invalid seat');
  }
  return state.seats.map((seat: { seat: string }) => seat.seat);
}

export async function resetCodexClassSession(deps: CodexSetupDeps, io: { out: (line: string) => void; confirm: () => Promise<boolean> }, session?: ResetSeats): Promise<'cancelled' | 'partial' | 'failed'> {
  const statePath = codexClassStatePath(deps.home, deps.env);
  let key = '';
  try {
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    if (state?.v !== 1 || (state.env && typeof state.env.name !== 'string')) throw new Error('invalid state');
    key = state.env?.name ?? '';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      io.out('Could not read Codex class state; nothing was removed.');
      return 'failed';
    }
  }
  const ledgers: Array<{ path: string; ids: string[] }> = [];
  if (session) {
    try {
      for (const path of new Set([session.seatsPath, ...(session.additionalSeatsPaths ?? [])])) ledgers.push({ path, ids: seatIds(path) });
    } catch { io.out('Could not read class seat state; nothing was removed.'); return 'failed'; }
  }
  io.out('Partial reset preview: remove Elanous-managed class settings and key from:');
  io.out(`  ${codexConfigPath(deps.home, deps.env)}`);
  io.out(`  ${codexEnvPath(deps.home, deps.env)}`);
  io.out(`  ${statePath}`);
  for (const ledger of ledgers) io.out(`  ${ledger.path} (${ledger.ids.length} class seat(s) to release)`);
  io.out(session ? 'Other session tokens, caches, tool sign-ins and desktop profile are NOT removed.' : 'Grant seats, other session tokens, caches, tool sign-ins and desktop profile are NOT removed.');
  if (!await io.confirm()) { io.out('Cancelled; nothing was removed.'); return 'cancelled'; }
  let seatFailure = false;
  if (session) {
    const send = session.fetch ?? fetch;
    const boundedFetch = (url: string, init?: RequestInit) => send(url, { ...init, signal: AbortSignal.timeout(10_000) });
    for (const ledger of ledgers) for (const id of ledger.ids) {
      try {
        if (!seatIds(ledger.path).includes(id)) continue; // a bundled seat may already have been released
        const result = await releaseClassSeat({ seatsPath: ledger.path, codexDeps: deps, grant: id, fetch: boundedFetch });
        if (!result.ok || result.claudeCodeError) seatFailure = true;
      } catch { seatFailure = true; }
    }
    if (seatFailure) io.out('Some class seats or settings could not be released; retry the reset.');
  }
  try {
    const result = await undoClassLlm(key, deps);
    if (!result.envCleared) { io.out('Codex class key could not be removed; retry the reset.'); return 'failed'; }
    if (seatFailure) return 'failed';
    if (session && inspectClassSession(deps, session.seatsPath, session.additionalSeatsPaths) !== 'clear') {
      io.out('Class session state remains or could not be checked; retry the reset.');
      return 'failed';
    }
    io.out('Codex class cleanup complete. Session reset is incomplete; other session data remains.');
    return 'partial';
  } catch {
    io.out('Codex class cleanup failed; retry the reset.');
    return 'failed';
  }
}

export async function runSessionReset(): Promise<void> {
  if (!stdin.isTTY || !stdout.isTTY) {
    console.error('Session reset requires an interactive terminal for confirmation.');
    process.exitCode = 1;
    return;
  }
  const rl = createInterface({ input: stdin, output: stdout });
  const deps = localCodexDeps();
  try {
    const result = await resetCodexClassSession(deps, {
      out: line => console.log(line),
      confirm: async () => (await rl.question('Remove the listed class settings and release the listed seats? [y/N] ')).trim().toLowerCase() === 'y',
    }, { seatsPath: seatsFile(effectiveInstanceRoot()), additionalSeatsPaths: [deviceSeatsFile(deps.home)] });
    if (result !== 'cancelled') process.exitCode = 1; // partial cleanup is not a complete session reset
  } finally { rl.close(); }
}
