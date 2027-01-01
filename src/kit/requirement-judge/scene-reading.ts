// READER-SEES-THE-WHOLE-SCENE — what the reader of a scene row gets besides the scene file.
// S: 12-28, 1412 of 1957 kept answers said «not measured» and green stood at 1 an hour.
// C: the reader got the one registered file. A scene that calls another scene showed no check at all, «what the review of #51129 reported»
//    named a text the reader never saw, and a green run was missed though the judge had proved it one step before.
// Q: what does a fair reading of one row need?
// A: the scene files the scene calls, the title and the words of the cell, and what the named review reported.
// 세 얼굴: 관측 = the reason of an unseen row is kept beside the answer · 판단 근거 = files, cell words, review words · 수복과 인계 = the reason names what a repaired scene must check.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import type { SceneSourceAt } from './sim-evidence-scenes.js';

export interface SceneFile { readonly path: string; readonly text: string }
const FILES_MAX = 6; // not-policy: the bound of one question, not an operating value
const BYTES_MAX = 90_000; // not-policy: the bound of one question, not an operating value
const REVIEW_CHARS = 3_000; // not-policy: the bound of one question, not an operating value

/** The scene files a scene calls, nearest first. Product code answers a scene and is never among them. */
export function sceneFilesCalled(source: string, module: string, head: string, pr: number, read: SceneSourceAt): SceneFile[] {
  const out: SceneFile[] = [], seen = new Set([module]);
  let size = source.length;
  const queue: SceneFile[] = [{ path: module, text: source }];
  while (queue.length && out.length < FILES_MAX) {
    const at = queue.shift()!;
    for (const found of at.text.matchAll(/(?:from\s+|import\(\s*)['"](\.{1,2}\/[^'"]+)['"]/gu)) {
      const path = normalize(join(dirname(at.path), found[1]!.replace(/\.(?:js|mjs)$/u, '.ts')));
      if (seen.has(path) || !/^src\/ux-sim\/sim-world\/[^/]+\/.+\.ts$/u.test(path)) continue;
      seen.add(path);
      let text: string | null = null;
      try { text = read(head, path, pr); } catch { /* an unreadable file is not shown */ }
      if (!text || size + text.length > BYTES_MAX || out.length >= FILES_MAX) continue;
      size += text.length;
      const file = { path, text };
      out.push(file); queue.push(file);
    }
  }
  return out;
}

const names = new Map<string, ReadonlyMap<number, string[]>>();
/** What the saved reviews of the pull requests named in `words` («the review of #51129») reported. Empty = none named or none kept. */
export function reviewWordsFor(stateRoot: string, words: string): string {
  const prs = [...new Set([...words.matchAll(/#(\d{3,6})\b/gu)].map(m => Number(m[1])))].slice(0, 2); // not-policy: a row names one review, two at most
  if (!prs.length) return '';
  const dir = join(stateRoot, 'review-results');
  let index = names.get(dir);
  if (!index) {
    const made = new Map<number, string[]>();
    if (existsSync(dir)) for (const name of readdirSync(dir)) {
      const pr = Number(/^pr-(\d+)-[0-9a-f]{12}\.json$/u.exec(name)?.[1] ?? 0);
      if (pr) made.set(pr, [...(made.get(pr) ?? []), name]);
    }
    names.set(dir, index = made);
  }
  const said: string[] = [];
  for (const pr of prs) for (const name of (index.get(pr) ?? []).sort()) {
    try {
      const last = readFileSync(join(dir, name), 'utf8').trim().split(/\r?\n/u).at(-1)!;
      const found = (JSON.parse(last) as { findings?: readonly { text?: unknown }[] }).findings ?? [];
      for (const one of found) if (typeof one.text === 'string' && one.text.trim()) said.push(`#${pr}: ${one.text.trim()}`);
    } catch { /* an unreadable review is not quoted */ }
  }
  return [...new Set(said)].join('\n').slice(0, REVIEW_CHARS);
}
