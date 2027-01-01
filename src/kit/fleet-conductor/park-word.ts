// A-CUT-PARK-TAKES-ITS-WORD-BACK (1 January: `eln fleet park msb1` was cut on 31 December after it had told the server to stop. The
// word it leaves on the server, «being taken away», is taken back when the command ends; this one never ended, and for 20 hours
// every check on msb1 was stopped within three minutes: 512 checks). A park command writes `parking/<server>.pid` while it runs. A
// file whose process is dead is a command that was cut: its word is taken back from the server, by the next park command and by
// every round of the conductor. Only HQ's own word is removed there (the script leaves a cloud's notice alone).
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const TRY_AGAIN_MS = 10 * 60_000; // not-policy: a server that did not answer is asked again after this, so a dead one cannot slow every round

export interface ParkWordPorts {
  /** Takes HQ's word back from the server (notice = null). false = the server did not take it. */
  tellServer?(host: string, notice: null): Promise<boolean>;
  alive?(pid: number): boolean;
  now?(): number;
  emit?(event: Record<string, unknown>): void;
}

const lives = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** The servers whose cut park was undone in this call. Never throws: a round must not stop for it. */
export async function takeBackDeadParks(conductorDir: string, ports: ParkWordPorts): Promise<string[]> {
  const dir = join(conductorDir, 'parking'), back: string[] = [];
  if (!ports.tellServer || !existsSync(dir)) return back;
  const now = ports.now?.() ?? Date.now(), alive = ports.alive ?? lives;
  let names: string[] = [];
  try { names = readdirSync(dir).filter(name => name.endsWith('.pid')); } catch { return back; }
  for (const name of names) {
    const host = name.slice(0, -4), file = join(dir, name), tried = join(dir, `${host}.tried`);
    try {
      const pid = Number(readFileSync(file, 'utf8'));
      if (pid > 0 && alive(pid)) continue;                     // the command still runs: its own end takes the word back
      if (existsSync(tried) && now - Number(readFileSync(tried, 'utf8')) < TRY_AGAIN_MS) continue;   // the time it says, not the file's own: the round's clock may be a played one
      const took = await ports.tellServer(host, null).catch(() => false);
      if (!took) { writeFileSync(tried, String(now)); ports.emit?.({ kind: 'park-server', step: 'word-not-taken-back', host, pid, why: 'the server did not answer; asked again later' }); continue; }
      rmSync(file, { force: true }); rmSync(tried, { force: true });
      back.push(host);
      ports.emit?.({ kind: 'park-server', step: 'word-taken-back', host, pid, why: 'the park command that told this server to stop is dead; its word was still on the server' });
    } catch { /* one server's file must not stop the others */ }
  }
  return back;
}
