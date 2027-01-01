/**
 * TERMINAL-PICTURE-ROAD, the els side: takes the app's frames out of the person's keys, writes the picture on this computer and
 * hands its path to the pane that was in front when ⌘V was pressed. Every other key passes unchanged and at once.
 *
 * Observe: `els logs` picture-road lines (bytes, time, reason). Judge: size, number of each part, first bytes, the pane in front.
 * Recover: any doubt ends the transfer with a reason the person reads in the app; nothing half is kept.
 */
import { randomBytes } from 'node:crypto';
import { imageFormatOf, MAGIC_HEAD_BYTES } from '../../clipboard/image-magic.js';
import { ATTACHMENT_MAX_BYTES } from '../../boot/attachment-policy.js';
import { FRAME_BEGIN, FRAME_END, ROAD_FRAME_MAX, ROAD_PART_BYTES, say, type RoadNo } from './wire.js';

export interface PictureReceiverDeps {
  /** This computer's name, for the line the person reads. */
  readonly computer: string;
  /** Straight to the terminal, outside the drawing. */
  readonly write: (text: string) => void;
  /** Writes the file and gives its path. */
  readonly save: (picture: Blob, filename: string) => Promise<string>;
  /** The pane that takes a paste now, or undefined (a question is open, a pane that only shows). */
  readonly target: () => string | undefined;
  /** Pastes the path there. `moved` = another pane is in front by now, `wait` = the person's keys are in the middle of something. */
  readonly paste: (target: string, path: string) => 'pasted' | 'moved' | 'wait';
  readonly log?: (event: string, data: Record<string, unknown>) => void;
  readonly setTimer?: (run: () => void, ms: number) => () => void;
  readonly now?: () => number;
  readonly id?: string;
}

/** Nothing came for this long: the line to the app is gone. */
const SILENT_MS = 15_000; // not-policy: only decides when a dead transfer is forgotten
/** A frame is written in one go; the rest of a broken one never comes. */
const HALF_FRAME_MS = 3_000; // not-policy: as above
const WAIT_MS = 100, WAITS = 30; // not-policy: the person ends a ctrl+b or a paste of their own within 3 s

interface Transfer { readonly number: number; readonly size: number; readonly target: string; readonly parts: Buffer[]; readonly since: number; bytes: number; saving?: true }

export type PictureReceiver = ReturnType<typeof createPictureReceiver>;
export function createPictureReceiver(deps: PictureReceiverDeps) {
  const id = deps.id ?? randomBytes(8).toString('hex');
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((run, ms) => { const handle = setTimeout(run, ms); handle.unref?.(); return () => clearTimeout(handle); });   // wait-reason: a sender that went away must not leave the view half open
  const computer = deps.computer.replace(/\.(?:local|lan)$/i, '').replace(/[^\w.-]/g, '-').slice(0, 40) || 'els';
  let held = '';
  let current: Transfer | undefined;
  let quiet: (() => void) | undefined, half: (() => void) | undefined;
  let left: (() => void) | undefined, leaving = false;

  const end = (): void => { quiet?.(); quiet = undefined; current = undefined; };
  const no = (transfer: number, why: RoadNo): void => {
    deps.log?.('picture-road-no', { why, bytes: current?.bytes ?? 0 });
    end();
    deps.write(say(id, 'no', transfer, why));
  };
  const listen = (): void => { quiet?.(); quiet = setTimer(() => { if (current && !current.saving) no(current.number, 'broken'); }, SILENT_MS); };

  const finish = async (one: Transfer): Promise<void> => {
    one.saving = true;
    const bytes = Buffer.concat(one.parts);
    const format = imageFormatOf(bytes.subarray(0, MAGIC_HEAD_BYTES))!;
    const at = new Date(now()).toISOString().replace(/\D/g, '').slice(0, 14);
    let path: string;
    try { path = await deps.save(new Blob([bytes], { type: `image/${format}` }), `picture-${at}.${format === 'jpeg' ? 'jpg' : format}`); }
    catch (error) { deps.log?.('picture-road-save-failed', { reason: String(error) }); if (current === one) no(one.number, 'not-saved'); return; }
    let pasted = deps.paste(one.target, path);
    for (let i = 0; pasted === 'wait' && i < WAITS; i++) { await new Promise<void>((resolve) => { setTimer(resolve, WAIT_MS); }); pasted = deps.paste(one.target, path); }
    if (current !== one) return;
    if (pasted !== 'pasted') { no(one.number, 'moved'); return; }
    deps.log?.('picture-road-done', { bytes: one.bytes, ms: now() - one.since });
    end();
    deps.write(say(id, 'done', one.number, one.bytes, computer));
  };

  const take = (body: string): void => {
    const [, verb, number, a = '', b = ''] = body.split(';');
    const transfer = Number(number);
    if (verb === 'drop') { if (current?.number === transfer && !current.saving) end(); left?.(); return; }
    if (leaving) return;
    if (verb === 'ask') {
      if (current && current.number !== transfer) { deps.write(say(id, 'no', transfer, 'busy')); return; }
      const size = Number(a);
      if (!(Number.isSafeInteger(size) && size > 0)) { no(transfer, 'broken'); return; }
      if (size > ATTACHMENT_MAX_BYTES) { no(transfer, 'too-large'); return; }
      const target = deps.target();
      if (target === undefined) { no(transfer, 'busy'); return; }
      current = { number: transfer, size, target, parts: [], bytes: 0, since: now() };
      listen();
      deps.write(say(id, 'ready', transfer, computer));
      return;
    }
    if (verb !== 'part' || !current || current.number !== transfer || current.saving) return;
    const bytes = Buffer.from(b, 'base64');
    if (Number(a) !== current.parts.length || !bytes.length || bytes.length > ROAD_PART_BYTES || current.bytes + bytes.length > current.size) { no(transfer, 'broken'); return; }
    if (current.parts.length === 0 && !imageFormatOf(bytes)) { no(transfer, 'not-a-picture'); return; }
    current.parts.push(bytes);
    current.bytes += bytes.length;
    listen();
    deps.write(say(id, 'got', transfer, current.bytes));
    if (current.bytes === current.size) void finish(current);
  };

  return {
    id,
    /** Goes after everything els draws. */
    offer: say(id, 'here', 1),
    busy: (): boolean => current !== undefined,
    /** The person's keys without the frames. */
    keys(text: string): string {
      if (!held && !text.includes(FRAME_BEGIN)) return text;
      half?.(); half = undefined;
      let rest = '', input = held + text;
      held = '';
      while (input) {
        const from = input.indexOf(FRAME_BEGIN);
        if (from < 0) { rest += input; break; }
        rest += input.slice(0, from);
        const raw = input.slice(from + FRAME_BEGIN.length);
        // The terminal's own answers may come between the pieces of a frame: they are keys for els.
        const stop = raw.indexOf(FRAME_END), upTo = stop < 0 ? raw.length : stop;
        let answers = '';
        // eslint-disable-next-line no-control-regex
        const body = raw.slice(0, upTo).replace(/\u001b\[[\d;?]*[A-Za-z]/g, (answer) => { answers += answer; return ''; }) + raw.slice(upTo);
        const own = `${id};`;
        // Not a frame of this view (a text somebody copied): it stays text.
        if (!body.startsWith(own.slice(0, body.length))) { rest += FRAME_BEGIN; input = raw; continue; }
        rest += answers;
        const to = body.indexOf(FRAME_END), again = body.indexOf(FRAME_BEGIN);
        if (again >= 0 && (to < 0 || again < to)) { input = body.slice(again); continue; }   // the end of this one was lost
        if (to < 0) {
          if (body.length > ROAD_FRAME_MAX) break;
          held = FRAME_BEGIN + body;
          half = setTimer(() => { held = ''; half = undefined; }, HALF_FRAME_MS);
          break;
        }
        take(body.slice(0, to));
        input = body.slice(to + FRAME_END.length);
      }
      return rest;
    },
    /** Before the terminal goes back to the shell: the app stops first, or the rest of a picture would be typed there. */
    leave(ms: number): Promise<void> {
      const one = current;
      leaving = true;
      if (!one || one.saving) return Promise.resolve();
      no(one.number, 'left');
      return new Promise((resolve) => { const cancel = setTimer(resolve, ms); left = () => { cancel(); resolve(); }; });
    },
  };
}
