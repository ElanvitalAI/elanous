// PASTED-PICTURE-REACHES-ELS-OVER-SSH (the CEO, 12-28) — «always ⌘V»: app → terminal → ssh → els → an agent at HQ.
//
// S: the picture is on the laptop, the agent at HQ. Before, the path of a laptop file was typed there: a dead one.
// Q: does the picture reach the pane in front at HQ through the terminal's own stream, and is nothing typed into a shell when els
//    is not there (never was, an older one, or gone since)?
// A: the page's sender and els's receiver as shipped, joined by a line with a delay that cuts the output into odd pieces. Behind
//    els stands a shell that keeps every letter typed into it.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createPictureRoad } from '../../../../apps/pwa/src/components/terminal/terminal-picture-road.js';
import { createTerminalPictureIntake } from '../../../../apps/pwa/src/components/terminal/terminal-picture.js';
import { saveAttachmentBlob } from '../../../boot/attachment-store.js';
import { createPictureReceiver } from '../../../els/picture-road/receiver.js';
import { FRAME_BEGIN, FRAME_END } from '../../../els/picture-road/wire.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'PASTED-PICTURE-REACHES-ELS-OVER-SSH';
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const picture = (size: number, head = PNG, type = 'image/png') => {
  const bytes = new Uint8Array(size).map((_, i) => (i * 31) & 255); bytes.set(head);
  return new File([bytes], '../../화면 shot.png', { type });
};

/** One terminal: the page on the left, on the right els (while it runs) or the shell. */
export function pictureLine(dir: string, opts: { delay?: number; cut?: number } = {}) {
  const typed = { shell: '', pane: '', keys: '' };
  let els: ReturnType<typeof createPictureReceiver> | null = null;
  let front: string | undefined = 'pane:p1';
  let typedOnTheWay = 0;
  const delay = () => wait(opts.delay ?? 1);
  const road = createPictureRoad(async (data) => { typedOnTheWay += data.length; await delay(); typedOnTheWay -= data.length; arrive(data); });
  let line = Promise.resolve();
  const show = (text: string) => { const cut = opts.cut ?? 7; line = line.then(async () => { await delay(); for (let i = 0; i < text.length; i += cut) road.seen(text.slice(i, i + cut)); }); };
  const arrive = (data: string) => { if (els) typed.keys += els.keys(data); else typed.shell += data; };
  const status: { text: string; vars?: Record<string, string | number> }[] = [];
  const intake = createTerminalPictureIntake({ canType: () => true, upload: async () => { throw new Error('uploaded to the laptop'); }, type: (text) => arrive(text),
    status: (text, vars) => { status.push({ text, ...(vars ? { vars } : {}) }); }, elsewhere: async () => true,
    road: { open: road.open, send: (file, progress) => road.send(file, progress) } });
  return {
    typed, road, intake, status, arrive, most: () => typedOnTheWay,
    last: () => status.at(-1),
    front(pane: string | undefined) { front = pane; },
    openEls() {
      els = createPictureReceiver({ computer: 'mshq.local', write: (text) => { if (els) show(text + els.offer); },
        save: async (blob, filename) => { const saved = await saveAttachmentBlob({ blob, filename, from: 'terminal', baseDir: join(dir, 'store') }); if (!saved.ok) throw new Error(saved.reason); return saved.entry.path; },
        target: () => front, paste: (target, path) => { if (target !== front) return 'moved'; typed.pane += path; return 'pasted'; } });
      show(`\u001b[?1049h a frame${els.offer}`);
      return els;
    },
    /** els ends: the far shell writes its prompt. `lost` = it went without a word. */
    closeEls(lost = false) { els = null; if (!lost) show('\u001b[?1049l$ '); },
    show, settled: async () => { await line; await delay(); await line; },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A pasted picture reaches els on the other side of ssh, and never a shell',
  async run(ctx) {
    const fail = (reason: string) => simWorldFailure(reason, id);
    const at = pictureLine(ctx.universeRoot, { cut: 3 + (ctx.seed % 11) });
    // An els that does not know pictures: it only draws.
    at.show('\u001b[?1049h an older els'); await at.settled();
    await at.intake.pictures([picture(4_000)]);
    if (at.typed.shell || at.last()?.text !== 'A picture cannot be sent here.') return fail('something was typed into an els that does not take pictures');

    const els = at.openEls(); await at.settled();
    const shot = picture(412 * 1024);
    const going = at.intake.pictures([shot]);
    at.arrive('한'); await wait(5); at.arrive('글'); await going;
    const path = at.typed.pane;
    if (!path || !existsSync(path)) return fail(`the pane at HQ got no picture: ${at.last()?.text}`);
    if (!readFileSync(path).equals(Buffer.from(await shot.arrayBuffer()))) return fail('the picture at HQ is not the one that was pasted');
    if (!/^picture-\d{14}\.png$/.test(basename(path))) return fail('the file was not named by the receiver');
    if ((statSync(path).mode & 0o077) !== 0) return fail('others may read the picture');
    if (at.typed.keys !== '한글') return fail(`keys typed meanwhile were changed: ${JSON.stringify(at.typed.keys.slice(0, 40))}`);
    const said = at.last();
    if (said?.text !== 'Sent 1 picture to {computer} ({size})' || said.vars?.computer !== 'mshq' || said.vars.size !== '412 KB') return fail(`the line does not say where it went: ${JSON.stringify(said)}`);

    // What is refused leaves nothing.
    const before = at.typed.pane;
    await at.intake.pictures([picture(5_000, [0x3c, 0x73, 0x76, 0x67], 'image/svg+xml')]);
    if (!at.last()?.text.startsWith('This picture format')) return fail('a file that is no picture was taken');
    await at.intake.pictures([picture(11 * 1024 * 1024)]);
    if (at.last()?.text !== 'Picture exceeds the attachment size limit.') return fail('11 MB were taken');
    if (at.typed.pane !== before) return fail('a refused picture was pasted');

    // A copied text that looks like a frame is text.
    const forged = `${FRAME_BEGIN}${'0'.repeat(16)};ask;1;5000${FRAME_END}`; at.typed.keys = ''; at.arrive(forged);
    if (at.typed.keys !== forged || els.busy()) return fail('a pasted text acted as a picture');

    // The connection went and the shell came back: not one byte.
    at.closeEls(); await at.settled();
    await at.intake.pictures([picture(4_000)]);
    if (at.typed.shell) return fail(`typed into the shell: ${JSON.stringify(at.typed.shell.slice(0, 60))}`);
    if (at.last()?.text !== 'A picture cannot be sent here.') return fail('the refusal was not said');
    ctx.recorder.event('desktop.picture-road.check', { seed: ctx.seed });
    return { ok: true };
  },
}];
