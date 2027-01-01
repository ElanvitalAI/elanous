// HIDDEN-COPY-IS-NEVER-KEPT — a copy that a password program marked as hidden never reaches the list,
// the file on disk or a log; a deleted copy stays gone after a read and after a restart.
//
// What is played here is only the system's own clipboard program (what `osascript` / `powershell`
// print). The played program prints the text even beside a mark, which the real helper never does:
// so it is the product's own decision (src/clipboard/hidden.ts) that keeps it out, in every step.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CopiedThingsService, copiedThingsFileName } from '../../../quick/copied.js';
import { MAC_HIDDEN_MARKS, type ClipboardHelper, type HelperRan } from '../../../clipboard/hidden.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** The clipboard of a played computer: its text, the marks beside it, and what the program prints. */
export interface PlayedClipboard {
  text: string | null;
  /** macOS: extra pasteboard types · Windows: extra format names */
  marks: string[];
  /** Windows: formats that carry a number (null = present, value not readable) */
  numbers: Record<string, number | null>;
  /** the program fails (no tool, no session) */
  broken: boolean;
  looks: number;
}
export const playedClipboard = (): PlayedClipboard => ({ text: null, marks: [], numbers: {}, broken: false, looks: 0 });

/** The system's program for `platform`, printing the form the real one prints. */
export function playedHelper(platform: 'darwin' | 'win32' | 'linux', board: PlayedClipboard): ClipboardHelper {
  let count = 0, last = '';
  return {
    platform,
    wayland: true,
    async run(cmd, args): Promise<HelperRan> {
      board.looks += 1;
      if (board.broken) return { ok: false, out: '' };
      const state = JSON.stringify([board.text, board.marks, board.numbers]);
      if (state !== last) { last = state; count += 1; }
      if (platform === 'darwin') {
        const types = board.text === null ? [] : ['public.utf8-plain-text', 'NSStringPboardType', ...board.marks];
        return { ok: true, out: JSON.stringify({ before: count, types, text: board.text, after: count }) };
      }
      if (platform === 'win32') {
        const formats = board.text === null ? [] : ['System.String', 'UnicodeText', 'Text', ...board.marks, ...Object.keys(board.numbers)];
        return { ok: true, out: JSON.stringify({ formats, numbers: board.numbers, ...(board.text === null ? {} : { text64: Buffer.from(board.text, 'utf8').toString('base64') }) }) };
      }
      // linux: `wl-paste --list-types`, then `wl-paste --no-newline`
      if (cmd === 'wl-paste' && args.includes('--list-types')) return { ok: true, out: ['text/plain', ...board.marks].join('\n') };
      return board.text === null ? { ok: false, out: '' } : { ok: true, out: board.text };
    },
  };
}

const LOOK_EVERY_MS = 2;
// wait-reason: several looks of the played clipboard must pass before the list is asked
const looks = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 12 * LOOK_EVERY_MS));

/** Every file under `dir`, read whole: a hidden text must be in none of them. */
function everyFile(dir: string): string {
  let all = '';
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    all += statSync(full).isDirectory() ? everyFile(full) : readFileSync(full, 'utf8');
  }
  return all;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HIDDEN-COPY-IS-NEVER-KEPT',
  title: 'A copy marked as hidden is never kept, and a deleted copy stays gone',
  async run(ctx) {
    const universe = join(ctx.universeRoot, 'hidden-copy');
    const fail = (line: string) => simWorldFailure(line, line);
    const said: string[] = [];
    const observe = (event: string, data: unknown): void => { said.push(`${event} ${JSON.stringify(data)}`); };
    // no played «is supported»: whether a system is watched is the product's own answer
    const base = { lookEveryMs: LOOK_EVERY_MS, writeClipboardText: async () => true, now: () => 1_000_000, computer: 'sim-computer', observe };
    const services: CopiedThingsService[] = [];
    const start = (root: string, helper: ClipboardHelper): CopiedThingsService => {
      const service = new CopiedThingsService(root, { ...base, clipboardHelper: helper });
      service.setEnabled(true, false, { ...base, clipboardHelper: helper });
      services.push(service);
      return service;
    };
    const texts = (service: CopiedThingsService): string[] => service.snapshot().entries.map(row => row.text);
    try {
      // ── macOS: a plain copy is kept, each of the marks keeps its copy out ──
      const macRoot = join(universe, 'mac');
      const mac = playedClipboard();
      const onMac = start(macRoot, playedHelper('darwin', mac));
      await looks();
      mac.text = 'a made-up address';
      await looks();
      if (!texts(onMac).includes('a made-up address')) return fail('a plain copy was not kept on macOS');
      const hiddenTexts: string[] = [];
      for (const mark of MAC_HIDDEN_MARKS) {
        const text = `made-up secret beside ${mark}`;
        hiddenTexts.push(text);
        mac.marks = [mark]; mac.text = text;
        await looks();
        if (texts(onMac).includes(text)) return fail(`a copy marked ${mark} reached the list`);
      }
      // a new plain copy replaces the marked one (a clipboard never loses its mark and keeps its text)
      mac.marks = []; mac.text = 'a made-up address';
      await looks();

      // ── Windows: not watched yet. No helper is started, nothing is kept, and the list says so ──
      // (which Windows marks hide a copy is decided in src/clipboard/hidden.ts and asked by its own test)
      const winRoot = join(universe, 'windows');
      const win = playedClipboard();
      const onWindows = start(winRoot, playedHelper('win32', win));
      await looks();
      win.text = 'a made-up plain note on Windows';
      await looks();
      win.marks = ['ExcludeClipboardContentFromMonitorProcessing']; win.text = 'made-up secret on Windows';
      hiddenTexts.push('made-up secret on Windows');
      await looks();
      const windowsList = onWindows.snapshot();
      if (win.looks !== 0) return fail(`Windows started the clipboard helper ${win.looks} times though it is not watched yet`);
      if (windowsList.entries.length !== 0) return fail('a copy was kept on Windows though it is not watched yet');
      if (windowsList.cannotUse !== 'not-on-this-computer-yet') return fail('the list on Windows did not say «not on this computer yet»');
      if (await onWindows.fromPhone('a made-up text sent from the phone to Windows') !== 'ok' || !texts(onWindows).includes('a made-up text sent from the phone to Windows')) return fail('a text from the phone was not kept on Windows');

      // ── the marks cannot be read: nothing is kept and the list says it cannot be used here ──
      const blindRoot = join(universe, 'no-tool');
      const blind = playedClipboard();
      blind.broken = true; blind.text = 'made-up text on a computer without a tool';
      hiddenTexts.push(blind.text);
      const onBlind = start(blindRoot, playedHelper('linux', blind));
      await looks();
      const blindList = onBlind.snapshot();
      if (blindList.entries.length !== 0) return fail('a copy was kept though its marks could not be read');
      if (blindList.cannotUse !== 'hidden-marks-unreadable') return fail('the list did not say that it cannot be used on this computer');
      if (onMac.snapshot().cannotUse) return fail('a computer whose marks are read said it cannot be used');
      // a text sent from the phone is still kept there: the line speaks only of this computer's clipboard
      if (await onBlind.fromPhone('a made-up text sent from the phone') !== 'ok') return fail('a text from the phone was refused where the marks cannot be read');
      if (!texts(onBlind).includes('a made-up text sent from the phone')) return fail('a text from the phone was not kept');

      // ── none of the hidden texts is in a file or in what was said ──
      const disk = everyFile(universe), spoken = said.join('\n');
      const leaked = hiddenTexts.find(text => disk.includes(text) || spoken.includes(text));
      if (leaked) return fail('a hidden copy reached a file on disk or a log');

      // ── a deleted copy stays gone: after a read, after more looks, after a restart ──
      mac.text = 'a made-up thing the person deletes';
      await looks();
      const row = onMac.snapshot().entries.find(entry => entry.text === 'a made-up thing the person deletes');
      if (!row) return fail('the copy to delete was not kept first');
      onMac.delete(row.id);
      const macFile = join(macRoot, copiedThingsFileName);
      for (let read = 0; read < 3; read += 1) {
        if (texts(onMac).includes(row.text)) return fail('a deleted copy came back on a read');
        await looks(); // it still lies on the clipboard
      }
      if (readFileSync(macFile, 'utf8').includes(row.text)) return fail('a deleted copy came back into the file');
      onMac.stop();
      const again = start(macRoot, playedHelper('darwin', mac));
      await looks();
      if (texts(again).includes(row.text) || readFileSync(macFile, 'utf8').includes(row.text)) return fail('a deleted copy came back after a restart');
      if (!texts(again).includes('a made-up address')) return fail('the restart lost a kept copy');
      mac.text = 'a made-up copy after the restart';
      await looks();
      if (!texts(again).includes('a made-up copy after the restart')) return fail('a new copy after the restart was not kept');

      // ── earlier entries: nothing is deleted by itself; one line until the person answers ──
      const earlierRoot = join(universe, 'earlier');
      mkdirSync(earlierRoot, { recursive: true });
      const earlierFile = join(earlierRoot, copiedThingsFileName);
      const earlierRows = [{ id: 'kept-before', text: 'a made-up earlier copy', when: 999_000, computer: 'sim-computer', pinned: false }];
      writeFileSync(earlierFile, JSON.stringify({ version: 1, enabled: false, entries: earlierRows }));
      const earlier = new CopiedThingsService(earlierRoot, { ...base, clipboardHelper: playedHelper('darwin', playedClipboard()) });
      services.push(earlier);
      const first = earlier.snapshot();
      if (first.notice !== 'hidden-no-longer-kept') return fail('the line about earlier copies was not shown');
      if (first.entries.length !== 1) return fail('an earlier copy was removed without the person');
      const kept = earlier.noticeRead();
      if (kept.notice || kept.entries.length !== 1) return fail('«keep them» removed a copy or left the line');
      writeFileSync(earlierFile, JSON.stringify({ version: 1, enabled: false, entries: earlierRows }));
      const emptied = new CopiedThingsService(earlierRoot, { ...base, clipboardHelper: playedHelper('darwin', playedClipboard()) });
      services.push(emptied);
      const afterEmpty = emptied.delete();
      if (afterEmpty.entries.length !== 0 || afterEmpty.notice) return fail('«empty the list» left a copy or the line');
      if (readFileSync(earlierFile, 'utf8').includes('a made-up earlier copy')) return fail('«empty the list» left the copy in the file');
      const fresh = new CopiedThingsService(join(universe, 'fresh'), { ...base, clipboardHelper: playedHelper('darwin', playedClipboard()) });
      services.push(fresh);
      if (fresh.snapshot().notice) return fail('a new list showed the line about earlier copies');

      ctx.recorder.event('hidden-copy', { macMarks: MAC_HIDDEN_MARKS.length, windows: 'not watched yet, no helper started', hiddenKept: 0, unreadableSays: 'cannot be used', deletedCameBack: false, earlierDeletedByItself: false });
      return { ok: true };
    } finally {
      for (const service of services) service.stop();
    }
  },
}];
