// MAIN-HOURLY: a few tests and scenes of main that everything else hangs on, once an hour, on a check server (Linux, as the servers that do the work).
// 12-31: #65104 made the start command of the fleet longer than Linux takes. For two hours no server could start a mission, and the scene that shows it would have run at 22:00.
// 세 얼굴: observe = gate-desk/main-hourly.json · judge = a file fails when it fails twice in one run · repair = one letter when it turns red, one incident a file until it is green.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cancel, submit, TERMINAL, type DeskStore, type JobKinds } from './index.js';
import type { MainSuitePolicy } from './main-suite.js';

export const MAIN_HOURLY = 'main-hourly';
export interface MainHourlyPorts { main(): string | null; /** null = it is green again */ tell(file: string, detail: string | null): void }
interface Look { main: string; at: string; key: string; done?: true }
interface Receipt { failures?: string[]; ran?: number; left?: string[]; unable?: string[] }
const HOUR = 3_600_000;

/** One look per desk pass: asks for the run when the hour is over, and says what it found when it ends. */
export function mainHourlyPass(store: DeskStore, kinds: JobKinds, policy: MainSuitePolicy, ports: MainHourlyPorts, now: number): void {
  const path = join(store.root, 'main-hourly.json'), files = policy.hourly;
  const write = (look: Look): void => { const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(look)); renameSync(tmp, path); };
  store.withLock(MAIN_HOURLY, () => {
    const look = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Look : null, over = !look || now - Date.parse(look.at) >= HOUR;
    if (look && !look.done) {
      const job = store.read(look.key);
      if (job && !TERMINAL.has(job.status) && !over) return;
      const at = join(store.root, 'receipts', look.key, 'receipt.json'), said = job?.status === 'done' && existsSync(at) ? JSON.parse(readFileSync(at, 'utf8')) as Receipt : null;
      const where = `main ${look.main.slice(0, 12)}, asked at ${look.at}`; // not-policy: length of a short commit
      for (const file of files) {
        const own = (list?: readonly string[]): string[] => (list ?? []).filter(x => x === file || x.startsWith(`${file} > `));
        if (!said?.ran) break;                            // the run itself is told, not each of its files
        const red = own(said.failures), blind = [...own(said.unable), ...own(said.left)], on = job?.host ?? 'a server';
        // The fault of 12-31 did not make its scene red: the script that never ran left no file to read. Not measured beside others that were is news too.
        const seen = red.length ? `red in two runs on ${on}` : blind.length ? `could not be measured on ${on}, others could` : null;
        ports.tell(file, seen && `${where}: ${seen}: ${[...red, ...blind].join(' · ').slice(0, 600)}`); // not-policy: length of a letter
      }
      const none = said ? [...said.left ?? [], ...said.unable ?? []].join(' · ') : job?.result?.why ?? job?.status ?? 'its job is gone';
      ports.tell('the run itself', said?.ran ? null : `${where}: nothing was measured: ${none.slice(0, 600)}`); // not-policy: length of a letter
      if (job && !TERMINAL.has(job.status)) cancel(store, job.key, now, undefined, { by: MAIN_HOURLY, why: 'the next hour begins' }, cur => cur.status === 'queued');
      write({ ...look, done: true });
    }
    const main = over ? ports.main() : null;
    if (!main || !files.length) return;
    const kind = kinds.kinds.get(MAIN_HOURLY);
    if (!kind) throw Error(`${MAIN_HOURLY}: a job kind is required`);
    const key = submit(store, kinds, { kind: MAIN_HOURLY, by: MAIN_HOURLY, params: { pr: '0', hour: new Date(now).toISOString().slice(0, 16), head: main, main, files: files.join(','),
      minutes: String(kind.timeoutMin - 10), file_minutes: String(policy.fileMinutes) } }, now).job.key; // not-policy: as SETUP_MINUTES of main-suite.ts
    write({ main, at: new Date(now).toISOString(), key });
  });
}
