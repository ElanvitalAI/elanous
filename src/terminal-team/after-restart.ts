// TERMINAL-TEAM — a team that was cut off when Elanous ended. Its programs ended with it and nothing starts again by itself, so the person
// is told what was cut off, from the record on the disk. A program that still runs without a window is named, and ends only on the
// person's word. Observe = the record and the list of processes · judge = the owner of the record is gone · recover = the person says it again.
import { execFile } from 'node:child_process';
import { spawnWindowsPowerShell } from '../platform/win-powershell-child.cjs';
import { readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { debug } from '../debug/log.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { isPidAlive } from '../process/pid-liveness.js';
import { psProcessStartMs } from '../process/ps-start.js';
import type { FamilyRecord } from './family.js';
import { stopSentence, openTeamRun, teamRunAt } from '../kit/team-run/run.js';
import { lineText, teamLines, teamRunOrgan } from '../kit/team-run/events.js';
import { teamRunPolicy } from '../kit/team-run/policy.js';
import { plainRow, WINDOWS_PROGRAMS } from './windows.js';
import { intoStore, memberId, type Append } from './on-line.js';

interface CutOffTeam { readonly team: string; readonly purpose: string; readonly running: false; readonly cutOff: true;
  readonly members: readonly { readonly name: string; readonly agent: string; readonly does: string; readonly state: 'done' | 'stopped' | 'unknown'; readonly why?: string }[] }

export const RESTARTED = 'Elanous was started again';
const STILL_RUNS = 'its program still runs without a window';
const NOT_SEEN = 'it could not be seen whether its program still runs';

interface CutOff { readonly file: string; readonly folder: string; readonly record: FamilyRecord; gone?: boolean }
export interface RunningProgram { readonly pid: number; readonly member: string }

/** The programs of this team in a list of processes: the folder of a team, with its random name, stands in the words its members were
 *  started with. A name that the list cannot spell is '' (the program still counts). Pure. */
export function programsOf(folder: string, table: string): RunningProgram[] {
  const own = `/terminal-teams/${basename(folder)}/`;
  return table.split('\n').flatMap((row) => {
    const [, pid, words] = /^\s*(\d+)\s+(.*)$/u.exec(row) ?? [];
    // An editor or a search that names the folder is not a member.
    if (!words?.includes(own) || !/^(?:\S*\/)?(?:(?:node|bun)\s+\S*\/)?(?:codex(?:\.js)?|claude)(?:\s|$)/u.test(words)) return [];
    const rest = words.split(own).slice(1).find((part) => /^(?:reports|claude)-/u.test(part)) ?? '';
    return [{ pid: Number(pid), member: /^(?:reports|claude)-([\p{L}\p{N}_-]+)/u.exec(rest)?.[1] ?? '' }];
  });
}

const running = (folder: string): Promise<RunningProgram[] | null> => new Promise((resolve) => {
  if (process.platform === 'win32') {
    spawnWindowsPowerShell((file, args, env) => execFile(file, args, { env, encoding: 'utf8', timeout: 30_000, maxBuffer: 32 << 20, windowsHide: true }, // not-policy: PowerShell itself needs seconds to start
      (error, out) => resolve(error ? null : programsOf(folder, out.split(/\r?\n/u).map(plainRow).join('\n')))), ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_PROGRAMS]);
    return;
  }
  execFile('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', timeout: 15_000, maxBuffer: 32 << 20, env: { ...process.env, LC_ALL: 'en_US.UTF-8' } }, // not-policy: a loaded computer answers within this
    (error, out) => resolve(error ? null : programsOf(folder, out)));
});

/** Null = finished, ended by the person, or still in the hands of a living service. */
function cutOff(folder: string): CutOff | null {
  const file = join(folder, 'family.json');
  try {
    const record = JSON.parse(readFileSync(file, 'utf8')) as FamilyRecord;
    if (!record.session || record.finished || record.stopping) return null;
    // Whoever wrote the record lived at that moment; a process with that number that began later is another one.
    if (isPidAlive(record.service) && (psProcessStartMs(record.service) ?? 0) <= statSync(file).mtimeMs) return null;
    return { file, folder, record };
  } catch { return null; } // no record or not readable: nothing can be said about it
}

export class AfterRestart {
  private found: Map<string, CutOff> | undefined;
  constructor(private readonly root: () => string = effectiveInstanceRoot, private readonly programs = running,
    private readonly kill: (pid: number) => void = (pid) => { process.kill(pid, 'SIGTERM'); }) {}

  /** Read once: only a service that is gone leaves such records behind. */
  private of(session: string): CutOff | undefined {
    if (!this.found) {
      this.found = new Map();
      const base = join(this.root(), 'terminal-teams');
      let names: string[] = [];
      try { names = readdirSync(base); } catch { /* no team was ever made here */ }
      const rows = names.flatMap((name) => cutOff(join(base, name)) ?? []).sort((a, b) => statSync(a.file).mtimeMs - statSync(b.file).mtimeMs);
      for (const row of rows) this.found.set(row.record.session, row); // the last one of a chat counts
      if (rows.length) debug.log('terminal.team', 'cut-off', { teams: rows.map((row) => row.record.root) });
    }
    return this.found.get(session);
  }

  /** Null = the list of processes could not be read. A program that was seen to be gone does not come back, so nobody looks again. */
  private async alive(cut: CutOff): Promise<readonly RunningProgram[] | null> {
    // Helpers without a terminal have no program of their own.
    const rows = cut.gone || !cut.record.members.some((row) => row.kind === 'terminal') ? [] : await this.programs(cut.folder);
    if (rows?.length === 0) cut.gone = true;
    return rows;
  }

  async view(session: string): Promise<CutOffTeam | null> {
    const cut = this.of(session);
    if (!cut) return null;
    const alive = await this.alive(cut);
    const members = cut.record.members.filter((row) => row.level > 0).map((row) => {
      const name = row.id.slice(row.id.indexOf('/') + 1);
      const still = alive?.some((one) => one.member === name || (one.member === '' && row.state !== 'done'));
      const why = still ? STILL_RUNS : row.state === 'done' ? '' : still === undefined ? NOT_SEEN : RESTARTED;
      const state = why === '' ? 'done' as const : why === RESTARTED ? 'stopped' as const : 'unknown' as const;
      return { name, agent: row.agent, does: row.does ?? '', state, ...(why ? { why } : {}) };
    });
    return { team: cut.record.root, purpose: cut.record.purpose, running: false, cutOff: true, members };
  }

  /** The person has read it. A program of the team that still runs is ended by its number; the terminals of today are not touched. */
  async close(session: string, team: string): Promise<{ readonly ok: boolean; readonly team: string; readonly stillAlive?: readonly string[] } | null> {
    const cut = this.of(session);
    if (!cut || cut.record.root !== team) return null;
    let left = await this.alive(cut);
    for (const one of left ?? []) { try { this.kill(one.pid); } catch { /* it has just ended by itself */ } }
    for (let turn = 0; left?.length && turn < 10; turn += 1) { // not-policy: a program that saves on its way out needs a moment
      await new Promise((resolve) => { setTimeout(resolve, 300); }); // wait-reason: the programs end
      left = await this.alive(cut);
    }
    if (left === null || left.length) return { ok: false, team, stillAlive: (left ?? []).map((one) => one.member) };
    writeFileSync(`${cut.file}.tmp`, JSON.stringify({ ...cut.record, stopping: true }, null, 1), { mode: 0o600 });
    renameSync(`${cut.file}.tmp`, cut.file);
    this.found!.delete(session);
    return { ok: true, team };
  }
}

/** The one of this service. */
export const earlierTeams = new AfterRestart();

/** Says on the one line of the chat that its team was cut off. The run is open again until the person has put it away, and its one stop ends
 *  whatever program of it still lives. A stop that did not reach all of them leaves the team cut off, so the next look says it again. */
export async function tellCutOff(chat: string, earlier: AfterRestart = earlierTeams, append: Append = intoStore): Promise<void> {
  const cut = await earlier.view(chat);
  if (!cut) return;
  const organ = teamRunOrgan(cut.team);
  if (teamRunAt(organ)) return;
  let there = true;
  const run = openTeamRun({ id: cut.team, chat, organ });
  run.add({ id: cut.team, name: cut.members.filter((one) => one.state === 'unknown').map((one) => one.name).join(', ') || cut.team, running: () => there,
    stop: async () => { there = (await earlier.close(chat, cut.team))?.ok === false; } });
  append(organ, [...cut.members.flatMap((one) => {
    const who = { member: memberId(one.name), node: lineText(one.does, teamRunPolicy().lines.textMax) };
    return one.state === 'unknown' ? teamLines({ kind: 'unknown', ...who, why: one.why! }) : teamLines({ kind: 'ended', ...who, how: one.state, ...(one.why ? { why: one.why } : {}) });
  }), ...teamLines({ kind: 'cut-off' })], chat);
  run.signal.addEventListener('abort', () => {
    void run.stop('').then((stop) => { if (!stop.left.length) append(organ, teamLines({ kind: 'over', how: 'cancelled', text: stopSentence(stop) }), chat); });
  }, { once: true });
}
