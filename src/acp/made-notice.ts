// MADE-SAYS-WHAT-IS-THERE — the last word on «I made it». Whatever the model answers, the files this turn made are opened when it ends;
// if one is still an empty file or an empty frame, the chat says so and offers to fill it. It reads only, and never fails a turn.
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import { debug } from '../debug/log.js';
import { classNoticeLocale } from '../kit/compute-grant/class-ended.js';
import { isMadeArtifactPath, readMadeFile } from '../kit/made-check/index.js';
import { checkOpenListHere, servesPeople, type OpenListAnswer } from '../works/open-list-check.js';

interface TurnLike {
  sessionId: string; cwd: string; userText: string; isAborted(): boolean; push(chunk: string): Promise<void>;
  pushToolCall(call: { id: string; name: string; args: Record<string, unknown> }): Promise<void>;
  pushToolResult(call: { id: string; name: string; result: unknown }): Promise<void>;
}

/** Tools that write a file at a path they are given. */
const WRITERS = new Set(['Write', 'Edit', 'MultiEdit']);
/** The answer already says it is only a frame. */
const SAID = /틀만|빈 틀|비어 있|empty frame|only (?:a|the) frame|still empty/i;

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') { try { return record(JSON.parse(value)); } catch { return null; } }
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** The folder of the app a written server file belongs to; null for a file that serves nobody. */
function appFolder(path: string, base: string): string | null {
  try { if (!servesPeople(path, readFileSync(path, 'utf8'))) return null; } catch { return null; }
  const inside = (at: string): boolean => { const way = relative(base, at); return !way.startsWith('..') && !isAbsolute(way); };
  let folder = dirname(path);
  for (let up = 0, at = folder; up < 3 && inside(at); up += 1, at = dirname(at)) if (existsSync(resolve(at, 'eln-app.json')) || existsSync(resolve(at, 'package.json'))) { folder = at; break; }
  // A repository somebody works in is not an app this turn made: it is not copied and started.
  return existsSync(resolve(folder, '.git')) ? null : folder;
}

/** The page app_build left on this computer, from its result. */
function builtPage(result: unknown): string | null {
  const row = record(result);
  const local = record(row?.local) ?? row;
  return typeof local?.workspace === 'string' ? resolve(local.workspace, 'frontend', 'index.html') : null;
}

export function withMadeNotice<T extends TurnLike>(run: (turn: T) => Promise<void>, opts: { machineLocale?: () => string | undefined; keep?: (sessionId: string, text: string) => void; /** The folder this turn's file tools write in. */ cwd?: () => string | undefined; openList?: (folder: string) => Promise<OpenListAnswer> } = {}): (turn: T) => Promise<void> {
  const machineLocale = opts.machineLocale ?? (() => Intl.DateTimeFormat().resolvedOptions().locale);
  return async (turn: T): Promise<void> => {
    const written = new Map<string, string>();
    const made = new Set<string>();
    const apps = new Set<string>();
    let missingBuildPath = false;
    let answer = '';
    const watched: T = Object.assign(Object.create(turn) as T, {
      push: (chunk: string) => { answer = (answer + chunk).slice(-4_000); return turn.push(chunk); },
      pushToolCall: (call: Parameters<TurnLike['pushToolCall']>[0]) => {
        const path = call.args?.file_path ?? call.args?.path;
        if (WRITERS.has(call.name) && typeof path === 'string') written.set(call.id, resolve(opts.cwd?.() ?? turn.cwd, path));
        return turn.pushToolCall(call);
      },
      pushToolResult: (call: Parameters<TurnLike['pushToolResult']>[0]) => {
        const path = call.name === 'app_build' ? builtPage(call.result) : written.get(call.id);
        if (path) made.add(path);
        else if (call.name === 'app_build') missingBuildPath = true;
        return turn.pushToolResult(call);
      },
    });
    await run(watched);
    if (turn.isAborted() || (!made.size && !missingBuildPath)) return;
    // app_build has already asked this of what it made, and its answer says so.
    for (const path of written.values()) { const folder = made.has(path) ? appFolder(path, resolve(opts.cwd?.() ?? turn.cwd)) : null; if (folder) apps.add(folder); }
    const open = await openApps(apps, opts.openList ?? checkOpenListHere);
    let bare: string[] = [];
    const unknown: string[] = missingBuildPath ? ['app_build'] : [];
    for (const path of made) {
      try {
        const page = readMadeFile(path);
        if (page?.state === 'empty' && isMadeArtifactPath(path)) unknown.push(path);
        else if (page && page.state !== 'filled') bare.push(path);
        else if (!page && (/\.html?$/i.test(path) || isMadeArtifactPath(path))) unknown.push(path);
      } catch { if (/\.html?$/i.test(path)) unknown.push(path); }
    }
    // The answer already told it: with one thing made «only a frame» is enough, with several each one must be named.
    if (SAID.test(answer)) bare = bare.length === 1 ? [] : bare.filter((path) => !answer.includes(basename(path)));
    if (!bare.length && !unknown.length && !open) return;
    try { debug.log('acp.turn', 'made-only-a-frame', { sessionId: turn.sessionId, files: bare.length, unverified: unknown.length }); } catch { /* observation */ }
    const korean = classNoticeLocale(turn.userText, process.env, machineLocale())?.toLowerCase().startsWith('ko');
    const lines: string[] = [];
    if (open === 'open') lines.push(korean
      ? '아직 완성이 아닙니다. 사람들이 남긴 이름과 연락처를 누구나 볼 수 있습니다.\n고칠까요?'
      : 'It is not finished yet: anybody can read the names and phone numbers people leave there.\nShall I repair that?');
    else if (open === 'unknown') lines.push(korean
      ? '사람들이 남긴 이름과 연락처가 남에게 보이지 않는지는 확인하지 못했습니다.'
      : 'I could not check whether the names and phone numbers people leave there stay hidden from others.');
    if (bare.length) lines.push(korean
      ? `열어 보니 아직 틀만 있고 내용이 비어 있습니다: ${named(bare)}\n내용을 채울까요?`
      : `I opened it: so far it is only a frame, with no content yet: ${named(bare)}\nShall I fill it in?`);
    if (unknown.length) {
      const pageOnly = unknown.every((path) => path === 'app_build' || /\.html?$/i.test(path));
      lines.push(korean
        ? `${pageOnly ? '페이지를' : '파일을'} 열어 확인할 수 없습니다: ${named(unknown)}\n다시 해 보세요.`
        : `${pageOnly ? 'I could not verify the page' : 'I could not open these files'}: ${named(unknown)}\nPlease try again.`);
    }
    const text = lines.join('\n\n');
    await turn.push(`\n\n${text}`);
    opts.keep?.(turn.sessionId, text); // a reopened chat must not keep only the false «made»
  };
}

/** A person knows a file by its name, not by the folder it lies in. */
const named = (paths: readonly string[]): string => [...new Set(paths.map((path) => basename(path)))].join(', ');

/** What was found in the apps of this turn: the worst answer counts. */
async function openApps(folders: ReadonlySet<string>, check: (folder: string) => Promise<OpenListAnswer>): Promise<'open' | 'unknown' | null> {
  let worst: 'unknown' | null = null;
  for (const folder of [...folders].slice(0, 2)) {
    const answer = await check(folder).catch((): OpenListAnswer => ({ state: 'unknown', why: 'the check failed' }));
    if (answer.state === 'open') return 'open';
    if (answer.state === 'unknown') worst = 'unknown';
  }
  return worst;
}
