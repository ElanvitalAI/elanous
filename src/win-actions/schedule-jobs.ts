// Scheduled Windows jobs: what a job does stands in a file of ours, Task Scheduler only gets its number.
//
// Task Scheduler starts a program without a shell. Quotes inside an argument are lost there, so a JSON input cannot travel
// in the command line. The task runs `elanous.cmd win job-run <id> <sha256>` without a window; the file <config>/win-jobs/<id>.json holds the
// action and its input exactly as the person approved them, and the number in the task says which content that was.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import policy from '../../graphs/policies/win-scheduled-jobs.yaml';
import { prodInstanceRoot } from '../instance/resolve.js';

type Kind = 'read' | 'change' | 'delete' | 'send';
/** The part of an action that decides whether it may run with nobody in front of the screen. */
export interface SchedulableAction { name: string; kind: Kind; steps?: readonly { do: string }[]; run?: { personal?: unknown } }
export interface JobSchedule { frequency: 'weekly'; days: string[]; time: string }
export interface JobRequest { name: string; action: string; input: Record<string, unknown>; schedule: JobSchedule; replace?: boolean }
export interface JobFile { version: 1; name: string; action: string; input: Record<string, unknown> }
export interface JobAnswer { at: string; ok: boolean; message?: string; result?: unknown }

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const KEYS = ['name', 'action', 'input', 'schedule', 'replace'];
const ID = /^[a-f0-9]{32}$/, SHA = /^[a-f0-9]{64}$/;
const ARGUMENTS = /^--headless "[^"]+" win job-run ([a-f0-9]{32}) ([a-f0-9]{64})$/;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Why this action may not run by itself, or null. Deleting and sending always need a person's yes at that moment. */
export function notSchedulable(name: string, actions: readonly SchedulableAction[]): string | null {
  const action = actions.find(candidate => candidate.name === name);
  if (!action) return 'The requested action is not an Elanous action.';
  // One level is all there is: an action of several steps may only name actions without steps (discover in run.ts).
  const parts = [action, ...(action.steps ?? []).map(step => actions.find(candidate => candidate.name === step.do))];
  if (parts.some(part => part?.name.startsWith('schedule.'))) return 'A job cannot schedule or remove other jobs.';
  if (parts.some(part => part?.run?.personal)) return 'A personal script cannot be scheduled yet.';
  const closed = parts.find(part => !part || (part.kind !== 'read' && part.kind !== 'change'));
  if (closed === undefined && parts.every(Boolean)) return null;
  return closed ? `${closed.name} ${closed.kind === 'delete' ? 'deletes' : 'sends'} something, so it asks each time and cannot be scheduled.` : 'One step of this action does not exist.';
}

/** The whole request is checked here, before anything is asked, written or registered. */
export function checkJobRequest(input: unknown, actions: readonly SchedulableAction[]): JobRequest {
  if (!isRecord(input)) throw Error('Expected a JSON object.');
  const unknown = Object.keys(input).find(key => !KEYS.includes(key));
  if (unknown !== undefined) throw Error(`Unknown field ${unknown}.`);
  const { name, action, input: jobInput, schedule, replace } = input;
  if (typeof name !== 'string' || !name.trim() || typeof action !== 'string' || !action.trim()) throw Error('Expected a job name and an action.');
  if (name !== name.trim() || name.length > 100 || name.endsWith('.') || /[\\/:*?"<>|\u0000-\u001f]/.test(name)) throw Error('A job name is at most 100 characters and has none of \\ / : * ? " < > | in it.');
  const reason = notSchedulable(action, actions);
  if (reason) throw Error(reason);
  if (!isRecord(jobInput) || !isRecord(schedule)) throw Error('Expected object input and schedule.');
  const { frequency, days, time } = schedule;
  if (frequency !== 'weekly' || !Array.isArray(days) || days.length === 0 || typeof time !== 'string' || !/^\d{2}:\d{2}$/.test(time)) throw Error('Expected a weekly schedule with days and time.');
  const wrongDay = days.find(day => !DAYS.includes(day as string));
  if (wrongDay !== undefined) throw Error(`Expected a day from Monday to Sunday, not ${JSON.stringify(wrongDay)}.`);
  const [hour, minute] = time.split(':').map(Number);
  if (hour! > 23 || minute! > 59) throw Error('Expected a valid time.');
  if (replace !== undefined && typeof replace !== 'boolean') throw Error('replace must be a boolean.');
  return input as unknown as JobRequest;
}

/** The installed program by its full path: `elanous` alone is not found by Task Scheduler. */
export function jobLauncher(configRoot: string, env: NodeJS.ProcessEnv = process.env): string {
  if (resolve(configRoot) !== resolve(prodInstanceRoot(homedir()))) throw Error('Jobs can only be scheduled from the Elanous that is installed on this PC.');
  const prefix = env.ELANOUS_INSTALL_PREFIX?.trim() || (env.LOCALAPPDATA ? win32.join(env.LOCALAPPDATA, 'Elanous') : '');
  const launcher = prefix ? win32.join(prefix, 'bin', 'elanous.cmd') : '';
  if (!launcher || !existsSync(launcher)) throw Error('The installed Elanous program was not found, so a job could not start it.');
  if (/["%]/.test(launcher)) throw Error('The folder of Elanous has a % in its name, and Windows cannot start a job there.');
  return launcher;
}

/** Windows' own console host without a window: otherwise a black window stands in front of the person's work for some seconds. */
export function jobCommand(launcher: string, line: string, env: NodeJS.ProcessEnv = process.env): { execute: string; arguments: string } {
  return { execute: win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'conhost.exe'), arguments: `--headless "${launcher}" ${line}` };
}

const jobsDir = (configRoot: string) => join(configRoot, 'win-jobs');
const jobPath = (configRoot: string, id: string) => join(jobsDir(configRoot), `${id}.json`);
const answerPath = (configRoot: string, id: string) => join(jobsDir(configRoot), `${id}.last.json`);

export function writeJob(configRoot: string, request: JobRequest): { id: string; arguments: string } {
  const id = randomUUID().replaceAll('-', '');
  const text = JSON.stringify({ version: 1, name: request.name, action: request.action, input: request.input } satisfies JobFile, null, 2) + '\n';
  mkdirSync(jobsDir(configRoot), { recursive: true });
  writeFileSync(jobPath(configRoot, id), text, { flag: 'wx', mode: 0o600 });
  return { id, arguments: `win job-run ${id} ${createHash('sha256').update(text).digest('hex')}` };
}

export function dropJob(configRoot: string, id: string): void {
  if (!ID.test(id)) return;
  for (const path of [jobPath(configRoot, id), answerPath(configRoot, id)]) rmSync(path, { force: true });
}

export function readJob(configRoot: string, id: string, sha: string): JobFile {
  if (!ID.test(id) || !SHA.test(sha)) throw Error('Expected the number of a scheduled job.');
  let text: string;
  try { text = readFileSync(jobPath(configRoot, id), 'utf8'); } catch { throw Error('The file of this job is gone. Remove the job and schedule it again.'); }
  if (createHash('sha256').update(text).digest('hex') !== sha) throw Error('The file of this job was changed after it was approved. Remove the job and schedule it again.');
  const job = JSON.parse(text) as JobFile;
  if (job.version !== 1 || typeof job.name !== 'string' || typeof job.action !== 'string' || !isRecord(job.input)) throw Error('The file of this job cannot be read.');
  return job;
}

export function writeAnswer(configRoot: string, id: string, answer: JobAnswer): void {
  let text = JSON.stringify(answer);
  if (Buffer.byteLength(text) > policy.answer_bytes) text = JSON.stringify({ at: answer.at, ok: answer.ok, message: answer.message ?? 'The answer was too long to keep.' });
  const path = answerPath(configRoot, id), temp = `${path}.${process.pid}`;
  writeFileSync(temp, text, { mode: 0o600 });
  renameSync(temp, path);
}

export function jobIdOf(taskArguments: unknown): { id: string; sha: string } | null {
  const match = typeof taskArguments === 'string' ? ARGUMENTS.exec(taskArguments) : null;
  return match ? { id: match[1]!, sha: match[2]! } : null;
}

/** One line of the scheduler becomes what a person wants to know: what it does, with what, and how the last run ended. */
export function describeJob(row: Record<string, unknown>, configRoot: string, actions: readonly SchedulableAction[]): Record<string, unknown> {
  const { arguments: taskArguments, ...job } = row;
  const number = jobIdOf(taskArguments);
  if (!number) {
    if (!Object.hasOwn(job, 'action')) return taskArguments === undefined ? job : { ...job, action: '', actionMissing: true, actionStatus: 'this job was not made by Elanous' };
    const action = typeof job.action === 'string' ? job.action : '', known = actions.some(candidate => candidate.name === action);
    return { ...job, actionMissing: !known, ...(action && !known ? { actionStatus: 'action no longer exists' } : {}) };
  }
  let file: JobFile;
  try { file = readJob(configRoot, number.id, number.sha); } catch (error) { return { ...job, action: '', actionMissing: true, actionStatus: (error as Error).message }; }
  let lastAnswer: JobAnswer | undefined;
  try { lastAnswer = JSON.parse(readFileSync(answerPath(configRoot, number.id), 'utf8')) as JobAnswer; } catch { /* it has not run yet */ }
  const known = actions.some(candidate => candidate.name === file.action);
  // The console host ends with 0 whatever our program said, so «success» counts only with our own answer from that run.
  if (job.lastResult === 'success') {
    const answered = lastAnswer && !(typeof job.lastRun === 'string' && Date.parse(lastAnswer.at) < Date.parse(job.lastRun));
    job.lastResult = answered ? (lastAnswer!.ok ? 'success' : 'failed') : 'no answer';
  }
  return { ...job, action: file.action, input: file.input, actionMissing: !known, ...(known ? {} : { actionStatus: 'action no longer exists' }), ...(lastAnswer ? { lastAnswer } : {}) };
}

export function jobQuestion(request: JobRequest, going: Record<string, unknown> | undefined): string {
  const line = `Run ${request.action} every ${request.schedule.days.join(', ')} at ${request.schedule.time} with input ${JSON.stringify(request.input)}? It runs without asking again, while you are signed in to Windows.`;
  return going ? `${line} This replaces the job «${String(going.name)}»${going.action ? ` (${String(going.action)})` : ''}.` : line;
}
