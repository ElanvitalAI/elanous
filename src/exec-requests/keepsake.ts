// The evening as a digital book, one PDF: the lines of the guest book, the drawings, the toasts and the greetings, in the order in which they came.
// In it stands what a wall of that evening may show, by the very rule of the wall (on-the-wall.ts), and nothing that was taken down. Everything stays on this computer.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { discoverChromeBinary } from '../browser-cdp/client.js';
import { guestDayBefore } from '../device-door/can-do.js';
import { draftOf } from '../device-door/elanous-sources.js';
import { isTakenDown } from '../device-door/taken-down.js';
import { GUEST_BOOK_GRAPH } from './guest-book.js';
import { GUEST_DRAWING_GRAPH } from './guest-drawing.js';
import { GUEST_WORDS_GRAPH } from './guest-words.js';
import { onTheWall } from './on-the-wall.js';
import { occasionNow } from './planner.js';
import { ExecRequestStore } from './store.js';

export interface Keepsake { readonly pictures: { readonly name: string; readonly svg: string }[]; readonly lines: string[]; readonly toasts: { readonly voices: readonly string[]; readonly closing: string }[]; readonly greetings: string[] }
export interface Evening { readonly since: number; readonly until: number }

/** The evening that goes on, or the last one that ended. */
export function lastEvening(root: string, now = Date.now()): Evening {
  const read = (path: string): unknown => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined;
  const open = read(guestDayBefore(root)) as { since?: string } | undefined, ended = read(join(root, 'device-door', 'guest-day-intervals.json')) as { since?: string; until?: string }[] | undefined;
  const last = open ?? ended?.at(-1), since = Date.parse(last?.since ?? ''), until = open ? now : Date.parse(ended?.at(-1)?.until ?? '');
  if (!Number.isFinite(since) || !Number.isFinite(until)) throw new Error('손님이 있던 저녁의 기록이 없습니다.');
  return { since, until };
}

export function collectKeepsake(root: string, evening: Evening): Keepsake {
  const book: Keepsake = { pictures: [], lines: [], toasts: [], greetings: [] };
  const wishes = new ExecRequestStore(root).list().filter((w) => { const at = Date.parse(w.createdAt); return w.from === 'device' && at >= evening.since && at <= evening.until && !isTakenDown(root, w.id); });
  for (const w of wishes.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))) for (const seat of w.seats) {
    if (seat.status !== 'done') continue;
    const summary = draftOf(root, seat) ?? (w.seats.length === 1 ? w.summary : ''), seen = summary ? onTheWall({ text: w.text, status: 'done', summary, seats: [seat] }, { root }) : null;
    if (!seen) continue;
    if (seat.graphId === GUEST_DRAWING_GRAPH) { if (seen.picture) book.pictures.push({ name: seen.text, svg: seen.picture }); }
    else if (seen.posters) for (const svg of seen.posters.filter(Boolean)) book.pictures.push({ name: seen.text, svg });
    else if (seen.toast) { if (seen.toast.closing) book.toasts.push(seen.toast); }
    else if (seen.text === seen.said) continue; // nothing was shown but that something was asked
    else if (seat.graphId === GUEST_BOOK_GRAPH) book.lines.push(seen.text);
    else if (seat.graphId === GUEST_WORDS_GRAPH) book.greetings.push(seen.text);
  }
  return book;
}

const html = (text: string): string => text.replace(/[&<>"']/gu, (c) => `&#${c.charCodeAt(0)};`);
const STYLE = `@page{size:A4;margin:18mm}*{box-sizing:border-box}body{margin:0;color:#1d1d1f;font-family:Pretendard,"Apple SD Gothic Neo","Malgun Gothic","Noto Sans CJK KR",sans-serif;word-break:keep-all;overflow-wrap:anywhere}
.cover{height:235mm;display:flex;flex-direction:column;justify-content:center}.cover h1{font-size:40pt;line-height:1.2;margin:0}.cover p{font-size:16pt;color:#555;margin:8mm 0 0}
section{break-before:page}h2{font-size:22pt;margin:0 0 8mm;break-after:avoid}figure{margin:0 0 9mm;break-inside:avoid}figure img{display:block;width:100%;border-radius:3mm}figcaption{font-size:13pt;color:#444;margin-top:3mm}
.line{font-size:16pt;line-height:1.5;padding:4mm 0;border-bottom:.3mm solid #ccc;break-inside:avoid}article{break-inside:avoid;margin:0 0 12mm}article p{font-size:13pt;line-height:1.6;color:#444;margin:0}article .close{font-size:20pt;line-height:1.4;font-weight:700;color:#1d1d1f;margin:0 0 4mm}`;
export function keepsakeHtml(book: Keepsake, cover: { readonly title: string; readonly day: string }): string {
  const part = (title: string, inside: string[]): string => inside.length ? `<section><h2>${title}</h2>${inside.join('\n')}</section>` : '', line = (text: string): string => `<div class="line">${html(text)}</div>`;
  return `<!doctype html><html lang="ko"><meta charset="utf-8"><title>${html(cover.title)}</title><style>${STYLE}</style><div class="cover"><h1>${html(cover.title)}</h1><p>${html(cover.day)}</p></div>
${part('방명록', book.lines.map(line))}
${part('함께 그린 그림', book.pictures.map((p) => `<figure><img alt="" src="data:image/svg+xml;base64,${Buffer.from(p.svg).toString('base64')}"><figcaption>${html(p.name)}</figcaption></figure>`))}
${part('함께 쓴 건배사', book.toasts.map((t) => `<article><p class="close">${html(t.closing)}</p>${t.voices.map((v) => `<p>${html(v)}</p>`).join('')}</article>`))}
${part('인사말', book.greetings.map(line))}
</html>`;
}

const dayOf = (at: number): string => { const d = new Date(at); return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`; };
async function printPdf(page: string, made: string, executablePath: string): Promise<void> {
  // Named in two parts, as in app-card/picture.ts: with the plain name the release bundle takes in the browser package, whose optional parts it cannot find.
  const { chromium } = await import(['playwright', 'core'].join('-')) as typeof import('playwright-core');
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const sheet = await browser.newPage(); await sheet.goto(pathToFileURL(page).href, { waitUntil: 'load' }); await sheet.evaluate(() => document.fonts?.ready);
    await sheet.pdf({ path: made, format: 'A4', preferCSSPageSize: true, printBackground: true });
  } finally { await browser.close(); }
}
export async function writeKeepsake(root: string, output: string, o: { readonly title?: string; /** «18:00»: what was said while the room was being prepared is no part of the evening. */ readonly from?: string } = {}): Promise<{ readonly file: string; readonly book: Keepsake }> {
  const evening = lastEvening(root), title = (o.title ?? occasionNow(root) ?? '').trim(); if (!title) throw new Error('표지에 쓸 이름이 없습니다. --title "<저녁 이름>" 을 붙여 주세요.');
  let since = evening.since;
  if (o.from !== undefined) { const hour = /^([01]?\d|2[0-3]):([0-5]\d)$/u.exec(o.from); if (!hour) throw new Error('--from 은 18:00 처럼 써 주세요.'); since = Math.max(since, new Date(evening.since).setHours(Number(hour[1]), Number(hour[2]), 0, 0)); }
  const book = collectKeepsake(root, { ...evening, since }); if (!book.lines.length && !book.pictures.length && !book.toasts.length && !book.greetings.length) throw new Error('책에 넣을 것이 없습니다.');
  const chrome = discoverChromeBinary() ?? Bun.which('chromium'); if (!chrome) throw new Error('책을 만들 크롬이 이 컴퓨터에 없습니다.');
  const file = resolve(output), scratch = mkdtempSync(join(tmpdir(), 'keepsake-'));
  try {
    const page = join(scratch, 'book.html'), made = join(scratch, 'book.pdf'); writeFileSync(page, keepsakeHtml(book, { title, day: dayOf(evening.since) }), { mode: 0o600 });
    await printPdf(page, made, chrome); writeFileSync(file, readFileSync(made), { mode: 0o600 });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  return { file, book };
}
