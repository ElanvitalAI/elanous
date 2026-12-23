// CHAT-LOG-ARCHIVE — chat mirror logs: one compressed bundle a day after `archive_after_days`. Nothing is ever deleted: the records
// (call time, model, usage) are what a cost question is answered from months later. The day is the one in the file name.
// Order: bundle → unpack beside it → compare every file byte for byte → only then the originals go. A crash before that leaves the
// files as they were and `.tmp` leftovers the next run overwrites.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../../kit/ops-values/reader.js';

export interface ChatLogPolicy { readonly archiveAfterDays: number; readonly maxDaysPerRun: number }

export function loadChatLogPolicy(path = join(policiesDir(), 'chat-log-retention.yaml')): ChatLogPolicy {
  const raw = parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  const days = (key: string): number => {
    const v = raw[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new Error(`chat-log-retention.yaml: ${key} must be a whole number of 1 or more`);
    return v;
  };
  return { archiveAfterDays: days('archive_after_days'), maxDaysPerRun: days('max_days_per_run') };
}

const LOG = /^chat-(\d{8})\d{6}[\w.-]*\.log$/;
const DAY_MS = 86_400_000;
const dayMs = (d: string): number => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)));

export interface ChatDay { readonly day: string; readonly files: readonly string[]; readonly bytes: number }

/** What a run would bundle, oldest day first. A day counts from its end, so a file is never touched before its full age. */
export function planChatLogs(dir: string, policy: ChatLogPolicy, nowMs: number): ChatDay[] {
  const days = new Map<string, string[]>();
  for (const name of readdirSync(dir)) {
    const day = LOG.exec(name)?.[1];
    if (day && (nowMs - dayMs(day) - DAY_MS) / DAY_MS >= policy.archiveAfterDays) days.set(day, [...(days.get(day) ?? []), name]);
  }
  return [...days].sort((a, b) => a[0].localeCompare(b[0])).slice(0, policy.maxDaysPerRun).map(([day, files]) => {
    let bytes = 0;
    for (const f of files) try { bytes += statSync(join(dir, f)).size; } catch { /* gone since the listing */ }
    return { day, files: files.sort(), bytes };
  });
}

export interface ChatDayResult { readonly day: string; readonly files: number; readonly freedBytes: number; readonly error?: string }

function archiveDay(dir: string, d: ChatDay): ChatDayResult {
  const failed = (error: string): ChatDayResult => ({ day: d.day, files: 0, freedBytes: 0, error });
  let bundle = join(dir, `chat-${d.day}.tar.gz`);
  for (let n = 2; existsSync(bundle); n += 1) bundle = join(dir, `chat-${d.day}.${n}.tar.gz`);
  const tmp = join(dir, `chat-${d.day}.tar.gz.tmp`);
  const list = join(dir, `chat-${d.day}.files.tmp`);
  const back = join(dir, `chat-${d.day}.check.tmp`);
  // COPYFILE_DISABLE: macOS tar adds a `._name` side file per log otherwise
  // Windows tar.exe reads a path argument in the ANSI code page: a Korean account folder goes in as the working folder, never as an argument.
  const tar = (cwd: string, ...args: string[]) => spawnSync('tar', args, { cwd, encoding: 'utf8', env: { ...process.env, COPYFILE_DISABLE: '1' } });
  try {
    writeFileSync(list, `${d.files.join('\n')}\n`);
    const made = tar(dir, '-czf', basename(tmp), '-T', basename(list));
    if (made.status !== 0) return failed(`tar: ${made.stderr?.trim() || made.error?.message || made.status}`);
    rmSync(back, { recursive: true, force: true }); mkdirSync(back);
    const read = tar(back, '-xzf', `../${basename(tmp)}`);
    const differs = read.status !== 0 ? 'the bundle' : d.files.find(f => !existsSync(join(back, f)) || !readFileSync(join(back, f)).equals(readFileSync(join(dir, f))));
    if (differs) return failed(`${differs} does not read back the same — files kept`);
    renameSync(tmp, bundle);
    let removed = 0;
    for (const f of d.files) try { unlinkSync(join(dir, f)); removed += 1; } catch { /* already gone */ }
    return { day: d.day, files: removed, freedBytes: d.bytes - statSync(bundle).size };
  } catch (e) {
    return failed(e instanceof Error ? e.message : String(e));
  } finally { for (const p of [tmp, list, back]) rmSync(p, { recursive: true, force: true }); }
}

export const applyChatLogs = (dir: string, plan: readonly ChatDay[]): ChatDayResult[] => plan.map(d => archiveDay(dir, d));

const mb = (n: number): string => `${(n / 1_000_000).toFixed(1)} MB`;

/** `eln logs archive-chat`: the plan per folder, or its result with `apply`. Exit code 1 when a folder or a day failed. */
export function runChatArchive(dirs: readonly string[], o: { readonly apply?: boolean; readonly json?: boolean }, print: (line: string) => void,
  policy: ChatLogPolicy = loadChatLogPolicy(), nowMs = Date.now()): number {
  let code = 0;
  for (const dir of dirs) {
    let plan: ChatDay[];
    try { plan = planChatLogs(dir, policy, nowMs); } catch (e) { print(`${dir}: ${e instanceof Error ? e.message : String(e)}`); code = 1; continue; }
    const done = o.apply ? applyChatLogs(dir, plan) : null;
    if (done?.some(d => d.error)) code = 1;
    const archive = { days: plan.length, files: plan.reduce((n, d) => n + d.files.length, 0), bytes: plan.reduce((n, d) => n + d.bytes, 0) };
    if (o.json) { print(JSON.stringify({ dir, applied: !!done, archive, results: done })); continue; }
    print(`${dir}\n  압축 ${archive.files}개 (${archive.days}일 · ${mb(archive.bytes)})${done ? '' : ' — 계획만, --apply 로 실행'}`);
    if (done) print(`  실제로 준 용량 ${mb(done.reduce((n, d) => n + d.freedBytes, 0))}${done.filter(d => d.error).map(d => `\n  실패 ${d.day}: ${d.error}`).join('')}`);
  }
  return code;
}
