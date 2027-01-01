/**
 * MY-OWN-SCRIPT-AS-AN-ACTION — the scripts the person allowed at this computer stand in the list and run with one press. What runs is the very content that was
 * read there (own-scripts.ts), never the file as it lies there a moment later. Each press asks for the finger (asked.ts), unless the person wrote `asks: false`. They are no actions of a rule or a widget: only a press of the owner starts one.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { debug } from '../debug/log.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { noticeHappened } from '../notices/notice-door.js';
import { actionFolders, type ActionFolders } from './list.js';
import { approvedScript, SECONDS_MAX, type ScriptReview } from './own-scripts.js';
import type { Done, Given, Lang } from './run.js';

const ANSWER_MS = 5000; // not-policy: how long a phone waits for the answer to a press
const KEPT_LINES = 20; // not-policy: what is kept of the output
const LINE_MAX = 200; // not-policy: one short line
const HEAD_MAX = 65_536; // not-policy: a bound on memory

interface Kept { readonly at: number; readonly ok: boolean; readonly last: string; readonly lines: readonly string[] }
const rootOf = (folders: ActionFolders): string => dirname(folders.mine);
const keptFile = (root: string, id: string): string => join(root, 'action-runs', `${id}.json`);
const keptOf = (root: string, id: string): Kept | null => { try { return JSON.parse(readFileSync(keptFile(root, id), 'utf8')) as Kept; } catch { return null; } };

/** Every script whose exact content was allowed at this computer. Windows has no `#!`: there are none. */
export function ownScripts(folders: ActionFolders = actionFolders()): readonly ScriptReview[] {
  if (process.platform === 'win32' || !existsSync(folders.mine)) return [];
  const seen = new Set<string>();
  return readdirSync(folders.mine).filter((name) => name.endsWith('.sh')).sort().flatMap((name) => {
    const script = approvedScript(rootOf(folders), name);
    return script && !seen.has(script.id) && seen.add(script.id) ? [script] : [];
  });
}
/** What leaves this computer: the name, whether it takes words, and how it went last. Never the script. */
export const listOwnScripts = (folders: ActionFolders = actionFolders()) => ownScripts(folders).map(({ id, name, takes }) => {
  const last = keptOf(rootOf(folders), id);
  return { id, title: { ko: name.ko, en: name.en }, kind: 'script' as const, takes, ...(last ? { last: { at: last.at, ok: last.ok, said: last.last } } : {}) };
});

/** Allowed once, but not as it lies there now: changed, or gone. */
export const wasAllowed = (id: string, folders: ActionFolders = actionFolders()): boolean => /^[a-z0-9][a-z0-9._-]{0,63}$/u.test(id) && existsSync(join(rootOf(folders), 'action-approvals', `${id}.json`));
/** What is missing before it can run, or null. Words that begin with «-» could be read as an option of a program: they never go in without a look. */
export const scriptNeeds = (script: ScriptReview, given: Given, lang: Lang): Done | null => (script.takes === 'text' && script.asks === false && given.text?.startsWith('-')
  ? { status: 400, body: { error: 'reads-as-option', said: lang === 'ko' ? '«-» 로 시작하는 글은 넘기지 않아요. 앞을 바꿔 적어 주세요' : 'Words that begin with «-» are not passed on. Begin them differently' } }
  : script.takes === 'text' && !given.text && !given.link
  ? { status: 400, body: { error: 'needs-text', said: lang === 'ko' ? '무엇으로 할지 적어 주세요' : 'Write what it should work on' } } : null);

const plain = (text: string): string => redactSecretText(text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/gu, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, '')).trim();
const linesOf = (text: string): string[] => text.split(/\r?\n|\r/u).map((line) => plain(line).slice(0, LINE_MAX)).filter(Boolean);
// Count physical lines before filtering: an empty line is still one of the first twenty.
const firstLinesOf = (text: string): string[] => text.split(/\r?\n|\r/u).slice(0, KEPT_LINES).map((line) => plain(line).slice(0, LINE_MAX));
/** Its own keys and tokens the daemon keeps to itself. */
function surroundings(): Record<string, string> {
  const from = process.env, path = [...new Set([...(from.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].filter(Boolean))].join(':');
  return { ...Object.fromEntries(['HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR'].flatMap((name) => (from[name] ? [[name, from[name]!]] : []))), LANG: from.LANG ?? 'en_US.UTF-8', PATH: path };
}

interface End { readonly code: number | null; readonly late: boolean; readonly head: string; readonly tail: string }
function runScript(script: ScriptReview, args: readonly string[], cwd: string, limitMs: number): Promise<End> {
  const dir = mkdtempSync(join(tmpdir(), 'own-script-')), file = join(dir, script.file);
  writeFileSync(file, script.content, { mode: 0o700, flag: 'wx' });
  return new Promise<End>((resolve) => {
    let head = '', tail = '', late = false, child: ChildProcess;
    const done = (code: number | null): void => { clearTimeout(timer); rmSync(dir, { recursive: true, force: true }); resolve({ code, late, head, tail }); };
    // With all it started: a script that waits for a child would otherwise leave it behind.
    const timer = setTimeout(() => { late = true; try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* it ended in this very moment */ } setTimeout(() => done(null), 2000).unref?.(); }, limitMs); // wait-reason: a script that does not end is ended
    // Next's global ProcessEnv type requires NODE_ENV, but this deliberately restricted child environment omits it.
    child = spawn(file, [...args], { cwd, env: surroundings() as NodeJS.ProcessEnv, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const take = (chunk: string): void => { if (head.length < HEAD_MAX) head += chunk.slice(0, HEAD_MAX - head.length); tail = (tail + chunk).slice(-HEAD_MAX); };
    child.stdout!.setEncoding('utf8').on('data', take); child.stderr!.setEncoding('utf8').on('data', take);
    // What it left running ends with it: nobody would see or stop it any more.
    child.once('exit', () => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* it left nothing behind */ } });
    child.once('error', () => done(null)); child.once('close', done);
  });
}

let running: { readonly id: string; readonly name: ScriptReview['name'] } | null = null;

export async function pressScript(script: ScriptReview, given: Given, lang: Lang, o: { readonly folders?: ActionFolders; /** 0: nobody waits for the answer, and how it went is always told by a notice, however quick it was. */ readonly answerMs?: number } = {}): Promise<Done> {
  const ko = lang === 'ko', name = script.name[lang], folders = o.folders ?? actionFolders(), root = rootOf(folders);
  const words = given.text ?? given.link;
  const needs = scriptNeeds(script, given, lang); if (needs) return needs;
  if (running) return { status: 409, body: { error: 'busy', said: ko ? `아직 «${running.name.ko}» 을 하고 있어요` : `«${running.name.en}» still runs` } };
  running = { id: script.id, name: script.name };
  let told = o.answerMs === 0;
  const began = Date.now(), limitMs = (script.seconds ?? SECONDS_MAX) * 1000;
  const work = (async (): Promise<Done> => {
    try {
      const end = await runScript(script, script.takes === 'text' ? [words!] : [], folders.mine, limitMs), ok = end.code === 0 && !end.late;
      const last = linesOf(end.tail).at(-1) ?? '';
      const said = end.late ? (ko ? `«${name}» 이 끝나지 않아 멈췄어요` : `«${name}» did not end and was stopped`)
        : ok ? last || (ko ? '했어요' : 'Done') : last ? (ko ? `하지 못했어요: ${last}` : `It failed: ${last}`) : ko ? '하지 못했어요' : 'It failed';
      mkdirSync(join(root, 'action-runs'), { recursive: true, mode: 0o700 });
      writeFileSync(keptFile(root, script.id), JSON.stringify({ at: Date.now(), ok, last: said, lines: firstLinesOf(end.head) } satisfies Kept), { mode: 0o600 });
      debug.log('actions', 'script-over', { action: script.id, code: end.code, late: end.late, ms: Date.now() - began, chars: end.head.length });
      if (told) noticeHappened({ key: `script-${script.id}-${began}`, kind: ok ? 'event_rule_result' : 'event_rule_told_failed', place: `script:${script.id}`, url: '/app/quick/', name, only: 'phone' });
      return ok ? { status: 200, body: { ok: true, said } } : { status: 502, body: { error: end.late ? 'too-long' : 'script-failed', said } };
    } finally { running = null; }
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const runs: Done = { status: 200, body: { ok: true, said: ko ? '하고 있어요. 끝나면 알려 드려요' : 'It runs. You will hear when it is done' } };
  const soon = new Promise<Done>((resolve) => { timer = setTimeout(() => { told = true; resolve(runs); }, o.answerMs ?? ANSWER_MS); }); // wait-reason: the phone hears at once that it runs
  const first = told ? runs : await Promise.race([work, soon]); clearTimeout(timer);
  if (told) void work.catch((error: unknown) => { debug.log('actions', 'script-lost', { action: script.id, error: error instanceof Error ? error.name : 'unknown' }, { level: 'warn' }); });
  return first;
}
