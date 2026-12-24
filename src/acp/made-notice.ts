// MADE-SAYS-WHAT-IS-THERE — the last word on «I made it». Whatever the model answers, the files this turn made are opened when it ends;
// if one is still an empty file or an empty frame, the chat says so and offers to fill it. It reads only, and never fails a turn.
import { basename, resolve } from 'node:path';
import { debug } from '../debug/log.js';
import { classNoticeLocale } from '../kit/compute-grant/class-ended.js';
import { readMadeFile } from '../kit/made-check/index.js';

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

/** The page app_build left on this computer, from its result. */
function builtPage(result: unknown): string | null {
  const row = record(result);
  const local = record(row?.local) ?? row;
  return typeof local?.workspace === 'string' ? resolve(local.workspace, 'frontend', 'index.html') : null;
}

export function withMadeNotice<T extends TurnLike>(run: (turn: T) => Promise<void>, opts: { machineLocale?: () => string | undefined; keep?: (sessionId: string, text: string) => void; /** The folder this turn's file tools write in. */ cwd?: () => string | undefined } = {}): (turn: T) => Promise<void> {
  const machineLocale = opts.machineLocale ?? (() => Intl.DateTimeFormat().resolvedOptions().locale);
  return async (turn: T): Promise<void> => {
    const written = new Map<string, string>();
    const made = new Set<string>();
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
    let bare: string[] = [];
    const unknown: string[] = missingBuildPath ? ['app_build'] : [];
    for (const path of made) {
      try {
        const page = readMadeFile(path);
        if (page && page.state !== 'filled') bare.push(path);
        else if (!page && /\.html?$/i.test(path)) unknown.push(path);
      } catch { if (/\.html?$/i.test(path)) unknown.push(path); }
    }
    // The answer already told it: with one thing made «only a frame» is enough, with several each one must be named.
    if (SAID.test(answer)) bare = bare.length === 1 ? [] : bare.filter((path) => !answer.includes(basename(path)));
    if (!bare.length && !unknown.length) return;
    try { debug.log('acp.turn', 'made-only-a-frame', { sessionId: turn.sessionId, files: bare.length, unverified: unknown.length }); } catch { /* observation */ }
    const korean = classNoticeLocale(turn.userText, process.env, machineLocale())?.toLowerCase().startsWith('ko');
    const lines: string[] = [];
    if (bare.length) lines.push(korean
      ? `열어 보니 아직 틀만 있고 내용이 비어 있습니다: ${bare.join(', ')}\n내용을 채울까요?`
      : `I opened it: so far it is only a frame, with no content yet: ${bare.join(', ')}\nShall I fill it in?`);
    if (unknown.length) lines.push(korean
      ? `페이지를 열어 확인할 수 없습니다: ${unknown.join(', ')}\n다시 해 보세요.`
      : `I could not verify the page: ${unknown.join(', ')}\nPlease try again.`);
    const text = lines.join('\n\n');
    await turn.push(`\n\n${text}`);
    opts.keep?.(turn.sessionId, text); // a reopened chat must not keep only the false «made»
  };
}
