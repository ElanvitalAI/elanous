// RAIL-WAIT-TRAIN-MERGE-IDLE — the OP composition hold: «새 열차 편성만 멈춘다».
// S: OP needs to stop boarding while a rail install or a merge incident is looked at; `traffic.json.hold` (traffic-hold.sh) is the
//    fleet's PR-launch hold — a different door with its own lock and meta file, and must not be borrowed or edited for this.
// A: a file next to the queue (`<queue>.composition-hold.json` = {reason, by, at, until}) written ONLY through `eln land train hold set`
//    (atomic · reason required · bounded minutes · always an `until`). serveQueue reads it at every pick boundary (no restart needed):
//    held = no NEW train boards; in-flight trains · lands · repairs · parked-car unparking · the upgrade release/drain run on.
// 세 얼굴: 관측 = `eln land train hold status` ⊕ the train ledger rows `train.composition-hold` (with inFlight) / `train.composition-resume`
//   / `train.composition-hold-error` / 판단 근거 = the file's reason ⊕ by ⊕ until / 수복과 인계 = `until` passes → the next pick boundary
//   resumes by itself (`train.composition-resume`) · `hold rm` resumes at once · an unreadable or INVALID file stops boarding and
//   writes a `train.composition-hold-error` row; `hold status` reports the error.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface CompositionHold { reason: string; until: string; by?: string; at?: string }
const holdPolicy = parseYaml(readFileSync(join(import.meta.dir, 'composition-hold.policy.yaml'), 'utf8')) as { max_minutes: number };
export const MAX_COMPOSITION_HOLD_MINUTES = holdPolicy.max_minutes;

export const compositionHoldPath = (queueFile: string): string => `${queueFile}.composition-hold.json`;

/** null = no hold (absent · expired). Other read failures and invalid content throw. */
export function readCompositionHold(file: string, now: number = Date.now()): CompositionHold | null {
  let row: Partial<Record<keyof CompositionHold, unknown>>;
  try { row = JSON.parse(readFileSync(file, 'utf8')); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`invalid composition hold file ${file}: ${String(e).slice(0, 120)}`);
  }
  const until = typeof row?.until === 'string' ? Date.parse(row.until) : NaN;
  // Require the writer's UTC format. Date.parse also accepts '0' and normalizes impossible dates.
  if (!row || typeof row.reason !== 'string' || !row.reason.trim() ||
      !Number.isFinite(until) || new Date(until).toISOString() !== row.until) {
    throw new Error(`invalid composition hold file ${file}: needs a non-empty reason and an ISO until`);
  }
  if (until <= now) return null;
  return { reason: row.reason, until: row.until as string, ...(typeof row.by === 'string' ? { by: row.by } : {}), ...(typeof row.at === 'string' ? { at: row.at } : {}) };
}

export function setCompositionHold(file: string, o: { reason: string; minutes: number; by: string }, now: number = Date.now()): CompositionHold {
  const reason = o.reason.trim();
  if (!reason) throw new Error('a hold needs a reason');
  if (!Number.isInteger(o.minutes) || o.minutes < 1 || o.minutes > MAX_COMPOSITION_HOLD_MINUTES) {
    throw new Error(`--minutes must be an integer 1..${MAX_COMPOSITION_HOLD_MINUTES} (a hold always ends)`);
  }
  const hold: CompositionHold = { reason: reason.slice(0, 200), by: o.by, at: new Date(now).toISOString(), until: new Date(now + o.minutes * 60_000).toISOString() };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(hold) + '\n');
  renameSync(tmp, file);
  return hold;
}

/** true = a file was removed. */
export function clearCompositionHold(file: string): boolean {
  if (!existsSync(file)) return false;
  rmSync(file, { force: true });
  return true;
}
