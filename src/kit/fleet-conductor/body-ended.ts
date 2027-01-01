// BODY-WRAP-SHIP, first piece — a body's end starts the conductor instead of waiting for its clock.
//
// S: 12-22, 45 missions: 13 minutes (median) from a mission's end to its harvest, 23 for the slowest tenth, against 17 minutes of work.
// Q: what is the least that ends that wait? A: the minute node that already visits the hosts asks each one which bodies ended, by reading the
//    files they leave there, and says so on the trigger event ledger; the conductor's own graph starts from that row (or from its clock).
//    Nothing is harvested here, so there is still one harvest path and one lock.
// Observation = `body-ended` events and the ledger row · Decision = the body's own end mark · Recovery = a host that does not answer, or a row
// nobody reads, is met by the clock (max_wait_min of graphs/triggers/fleet-conductor.yaml) as before.
import { linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resultSaid } from './batch-read.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../loops/trigger-events.js';

export const BODY_ENDED_TOPIC = 'fleet.body-ended';
export interface PlacedBody { readonly id: string; readonly host: string; readonly state: string; readonly missionId?: string | null; readonly executionPath?: string; readonly gateway?: unknown; readonly adopted?: { readonly endedAt?: string } }

/** One shell read per host: prints the id of every listed batch that left its end mark, and how many seconds old the mark is by that host's
 *  own clock (a body or a launch that died without one has no age). A mission whose number HQ does not know yet is
 *  named by its receipt; with no receipt either, a launch whose process is gone has ended (the rule readMission applies). */
export function endedScript(rows: readonly PlacedBody[], workOf: (id: string) => string): string {
  return rows.map(b => {
    const w = workOf(b.id), old = (file: string) => `$(( $(date +%s) - $(date -r ${file} +%s) ))`;
    // A supervisor's mission the conductor took over has no execution path in its row, only its number.
    // The end mark is written before its process goes, so a process that is gone without one was ended from outside. It waited for the clock
    // before (12-24: a server's keeper ended bodies there, and nothing said so).
    if (b.executionPath !== 'mission' && !b.missionId && !b.adopted) return `if [ -f ${w}/batch.rc ]; then echo ${b.id} ${old(`${w}/batch.rc`)}
elif ${resultSaid(`${w}/batch.out`)} && [ -s ${w}/batch.pid ]; then echo ${b.id} ${old(`${w}/batch.out`)}
elif [ -s ${w}/batch.pid ]; then p=$(cat ${w}/batch.pid); case "$p" in *[!0-9]*|'') ;; *) kill -0 "$p" 2>/dev/null || [ -f ${w}/batch.rc ] || echo ${b.id} ;; esac
fi`;
    return `m='${b.missionId ?? ''}'; e=; [ -n "$m" ] || m=$(sed -n 's/.*"missionId": *"\\([0-9a-fA-F-]*\\)".*/\\1/p' ${w}/receipt.json 2>/dev/null | head -n 1)
if [ -e ${w}/failed ]; then e=${old(`${w}/failed`)}
elif [ -n "$m" ]; then grep -Eq '"status": *"(done|completed|cancelled|failed)"' "$HOME/.elanous/agent-missions/$m.json" 2>/dev/null && e=${old('"$HOME/.elanous/agent-missions/$m.json"')}
elif [ -s ${w}/launch.pid ]; then p=$(cat ${w}/launch.pid); case "$p" in *[!0-9]*|'') ;; *) kill -0 "$p" 2>/dev/null || [ -s ${w}/receipt.json ] || e=' ' ;; esac
fi
[ -z "$e" ] || echo ${b.id} $e`;
  }).join('\n');
}

/** The gateway's own jobs that have a result or passed their deadline, read at HQ without fetching the result · null = none could be read.
 *  `seconds` covers the whole list; `turn` starts it at another job each minute. */
export function endedGatewayJobs(ids: readonly string[], seconds: number, turn: number, gateway: (seconds: number) => { result(id: string): { expired: boolean; result: unknown } }): string[] | null {
  const until = Date.now() + seconds * 1000, ended: string[] = []; let read = 0;
  for (let i = 0; i < ids.length && Date.now() < until; i++) {
    const id = ids[(turn + i) % ids.length]!;
    try { const job = gateway((until - Date.now()) / 1000).result(id); read++; if (job.result || job.expired) ended.push(id); } catch { /* asked again next minute */ }
  }
  return read ? ended : null;
}

/** Who says that a body ended: `<id>~<n>` holds `<time> <pid>` until the row is written, then `<time> said`. Files appear whole and only one
 *  process can create a given one. When the holder died before `said`, the event ledger tells whether its row was written; if not, the next
 *  number is free to take, so a pass cut off anywhere is finished by a later one and never doubled. */
function endClaims(dir: string, now: Date, eventLedger: string) {
  const temp = join(dir, `.${process.pid}.tmp`), of = (id: string, n: number) => join(dir, `${id}~${n}`);
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as { code?: string }).code === 'EPERM'; } };
  const names = (line: string, id: string) => { try { const row = JSON.parse(line) as { topic?: string; batches?: string }; return row.topic === BODY_ENDED_TOPIC && String(row.batches).split(' ').includes(id); } catch { return false; /* a torn line said nothing */ } };
  const told = (id: string) => { try { return readFileSync(eventLedger, 'utf8').split('\n').some(l => l.includes(id) && names(l, id)); } catch (e) { if ((e as { code?: string }).code === 'ENOENT') return false; throw e; } };
  const numbers = (id: string) => readdirSync(dir).filter(f => f.slice(0, f.lastIndexOf('~')) === id).map(f => Number(f.slice(f.lastIndexOf('~') + 1))).sort((a, b) => a - b);
  const said = (id: string, n: number) => { writeFileSync(temp, `${now.toISOString()} said`); renameSync(temp, of(id, n)); };
  return {
    said,
    /** The number a pass may take for this body · null = it was said, or a pass that is still alive has it, however slow it is. */
    free(id: string): number | null {
      const last = numbers(id).at(-1); if (last === undefined) return 0;
      let by = ''; try { by = readFileSync(of(id, last), 'utf8').split(' ')[1] ?? ''; } catch { return null; }   // just given back: next minute
      if (by === 'said' || alive(Number(by))) return null;
      if (!told(id)) return last + 1;
      said(id, last); return null;
    },
    take(id: string, n: number): boolean {
      writeFileSync(temp, `${now.toISOString()} ${process.pid}`);
      try { linkSync(temp, of(id, n)); return true; } catch (e) { if ((e as { code?: string }).code === 'EEXIST') return false; throw e; } finally { rmSync(temp, { force: true }); }
    },
    /** Lower numbers go first: a pass cut off here leaves the one that says «said». */
    forget(id: string, after: number): void {
      const all = numbers(id); let at = '', by = ''; try { [at = '', by = ''] = readFileSync(of(id, all.at(-1)!), 'utf8').split(' '); } catch { return; }
      if (by === 'said' && !(+now - Date.parse(at) < after)) for (const n of all) rmSync(of(id, n), { force: true });
    },
    drop: (id: string, n: number) => rmSync(of(id, n), { force: true }),
  };
}

/** Say once per body that it ended. `ask` = the host's answer, null when it did not give one. The host asked longest ago is asked first, and
 *  one is asked even when the minute is used up, so a silent host cannot keep the ones behind it from being read. */
export function noticeEndedBodies(d: { dir: string; now: Date; staleMin: number }, batches: readonly PlacedBody[], ask: (host: string, rows: readonly PlacedBody[]) => string | null, inTime: () => boolean): { ended: string[]; unread: string[] } {
  const claims = join(d.dir, 'body-ended'), askedFile = join(d.dir, 'body-ended-asked.json');
  mkdirSync(claims, { recursive: true });
  let asked: Record<string, number> = {};
  try { asked = JSON.parse(readFileSync(askedFile, 'utf8')) as Record<string, number>; } catch { /* the first run */ }
  const placed = batches.filter(b => b.state === 'placed' && !b.adopted?.endedAt), ended: string[] = [], unread: string[] = [];
  const eventLedger = triggerEventLedgerPath(join(d.dir, '..', '..')), claim = endClaims(claims, d.now, eventLedger);
  // A claim means its host said so already: what a dead pass left is said now, also when the clock harvested the body in between.
  const claimed = readdirSync(claims).filter(f => f.includes('~')).map(f => f.slice(0, f.lastIndexOf('~'))), turn = new Map<string, number>();
  for (const id of new Set([...placed.map(b => b.id), ...claimed])) { const n = claim.free(id); if (n !== null) turn.set(id, n); }
  ended.push(...[...turn].filter(([, n]) => n > 0).map(([id]) => id));
  const open = placed.filter(b => turn.get(b.id) === 0);
  const hosts = [...new Set(open.map(b => b.host))].sort((a, b) => (asked[a] ?? 0) - (asked[b] ?? 0));
  for (const [i, host] of hosts.entries()) {
    const rows = open.filter(b => b.host === host);
    const answer = i === 0 || inTime() ? (asked[host] = +d.now, ask(host, rows)) : null;
    if (answer === null) { unread.push(host); continue; }
    const said = new Set(answer.split(/\s+/));
    ended.push(...rows.filter(b => said.has(b.id)).map(b => b.id));
  }
  const mine = ended.filter(id => claim.take(id, turn.get(id)!));
  if (mine.length) {
    try { appendTriggerEvent(eventLedger, BODY_ENDED_TOPIC, { batches: mine.join(' '), count: mine.length }, d.now); }
    catch (e) { for (const id of mine) claim.drop(id, turn.get(id)!); throw e; }
    for (const id of mine) claim.said(id, turn.get(id)!);
  }
  // A said claim outlives its batch by the age at which a run counts as dead, so a pass that read an older ledger still finds it. One that
  // was not said stays until it is.
  const live = new Set(batches.filter(b => b.state === 'placed').map(b => b.id));
  for (const id of new Set(claimed)) if (!live.has(id)) claim.forget(id, d.staleMin * 60_000);
  writeFileSync(`${askedFile}.${process.pid}.tmp`, JSON.stringify(Object.fromEntries(Object.entries(asked).filter(([h]) => hosts.includes(h))))); renameSync(`${askedFile}.${process.pid}.tmp`, askedFile);
  return { ended: mine, unread };
}
