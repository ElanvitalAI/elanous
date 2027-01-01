// The evening becomes a book: what the wall could show, once each and in its order; nothing that was taken down, refused, still waiting, or said on another day.
// The records are made up in the form in which the runner keeps them; the store, the rule of the wall, the browser and the PDF are the real ones, and the PDF is read back.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFParse } from 'pdf-parse';
import { guestsOff, guestsOn } from '../../../device-door/guest-day.js';
import { setTakenDown } from '../../../device-door/taken-down.js';
import { NOT_SHOWN } from '../../../exec-requests/guest-book.js';
import { writeKeepsake } from '../../../exec-requests/keepsake.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-BOOK-KEEPSAKE', title: 'The evening becomes a digital book (PDF), with what the wall could show and nothing else',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'keepsake'); for (const folder of ['drawings', 'toasts']) mkdirSync(join(root, folder), { recursive: true });
      const day = (time: string): Date => new Date(`2026-10-15T${time}:00`); guestsOn(root, '우리 첫 저녁', day('17:30'));
      const store = new ExecRequestStore(root), add = (graphId: string, summary: string, at = '19:00', more: { status?: 'done' | 'failed' | 'running'; from?: 'device' | 'watch' } = {}): string => {
        const w = store.create('아무개가 한 말 RAW', undefined, more.from ?? 'device'), status = more.status ?? 'done';
        store.save({ ...w, createdAt: day(at).toISOString(), status, summary, seats: [{ seat: 'CMO', title: '', status, graphId, runId: w.id }] }); return w.id;
      };
      const bare = (text: string): string => text.replace(/[\s\p{Cc}]+/gu, ''); // a PDF keeps places, not spaces
      const picture = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90"><path d="M0 0H160V90H0Z" fill="#3366aa"/></svg>';
      for (let i = 0; i < 12; i += 1) writeFileSync(join(root, 'drawings', `${add('guest-drawing', `그림${i}번`)}.svg`), picture); // not-policy: a full evening
      for (let i = 0; i < 20; i += 1) add('guest-book', `한줄${i}번 & <민지>`, `18:${10 + i}`); // not-policy: a full evening
      for (const [i, voices] of [['반가운 얼굴들'], []].entries()) writeFileSync(join(root, 'toasts', `${add('guest-toast', '건배사')}.json`), JSON.stringify({ voices, closing: `건배${i}번` }));
      add('guest-words', '인사0번');
      setTakenDown(root, add('guest-book', '내린말'), true); add('guest-book', NOT_SHOWN); add('guest-words', NOT_SHOWN); add('guest-book', '기다리는말', '19:00', { status: 'running' }); add('guest-drawing', '실패한그림', '19:00', { status: 'failed' });
      add('short-text', '주인만본글'); add('guest-book', '준비중말', '17:40'); add('guest-book', '어제말', '12:00'); add('guest-book', '주인말', '19:00', { from: 'watch' });
      const read = async (file: string): Promise<{ text: string; pages: number }> => { const pdf = new PDFParse({ data: new Uint8Array(readFileSync(file)) }); try { const got = await pdf.getText(); return { text: bare(got.text), pages: got.total }; } finally { await pdf.destroy(); } };
      const check = async (name: string): Promise<void> => {
        const made = await writeKeepsake(root, join(root, name), { from: '18:00', title: '우리 첫 저녁' }), { text, pages } = await read(made.file);
        for (const [word, count] of [['그림', 12], ['한줄', 20], ['건배', 2], ['인사', 1]] as const) for (let i = 0; i < count; i += 1) assert.equal(text.split(`${word}${i}번`).length - 1, 1, `expected ${word}${i}번 once in ${name}`);
        for (const word of ['우리 첫 저녁', '2026년 10월 15일', '<민지>', '반가운 얼굴들']) assert.ok(text.includes(bare(word)), `expected «${word}» in ${name}`);
        for (const word of ['내린말', '기다리는말', '실패한그림', '주인만본글', '준비중말', '어제말', '주인말', 'RAW', NOT_SHOWN]) assert.ok(!text.includes(bare(word)), `expected no «${word}» in ${name}`);
        assert.ok(text.indexOf('한줄0번') < text.indexOf('한줄19번'), 'expected the lines in their order'); assert.ok(pages > 3 && pages < 14, `expected a thin book; observed ${pages} pages`); // not-policy: twelve drawings, two on a page
      };
      await check('during.pdf'); guestsOff(root); await check('after.pdf');
      await assert.rejects(writeKeepsake(join(ctx.universeRoot, 'nobody'), join(root, 'none.pdf'), { title: '없음' }), /기록이 없습니다/u);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
