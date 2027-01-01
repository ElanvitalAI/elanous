// CHAT-EDITS-A-PICTURE — «make the red cup blue» about a picture of this chat. 01-01: the chat of a phone said «I will do that when you
// allow it in the chat», and no chat could do it. Now one tool takes a picture of THIS chat and a wish and gives a new picture; the
// old one is never touched. It is made by an account the person has already connected, whatever model the chat itself runs on.
// 세 얼굴: 관측 = `chat.picture-edit` / 판단 근거 = graphs/policies/chat-picture-edit.yaml / 인계 = one sentence that says what is missing.
import { realpathSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import pack from '../../graphs/policies/chat-picture-edit.yaml';
import { filesOf, keepAttachments, keptShelf, noteMade } from '../boot/attachment-keep.js';
import { ATTACHMENT_MAX_BYTES } from '../boot/attachment-policy.js';
import { saveAttachmentBlob } from '../boot/attachment-store.js';
import { conversationFiles } from '../browser-shared/browser-file-authority.js';
import { debug } from '../debug/log.js';
import { isHeic, jpegOfHeic } from '../image/heic.js';
import { createCodexImageEngine } from '../kit/atelier-image/codex.js';
import type { Image, ImageResult } from '../kit/atelier-image/contract.js';
import { editWithGoogle } from '../kit/atelier-image/google.js';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import { sessionRoot } from '../session/index.js';
import { ofThisChat, placeOf } from './chat-picture.js';
import { PICTURE_EDIT, type MadePicture, type PictureMaker } from './made-picture.js';

const policy = pack as { order: readonly ('codex' | 'google')[]; timeout_s: number; long_side_px: number; max_wish_chars: number; keep: string; google_prompt: string };
if (!policy.order.length || policy.order.some((one) => one !== 'codex' && one !== 'google') || !(policy.timeout_s > 0) || !(policy.long_side_px > 0)
  || !(policy.max_wish_chars > 0) || !policy.keep.includes('{{wish}}') || !policy.google_prompt.includes('{{input}}') || !policy.google_prompt.includes('{{instruction}}')) throw new Error('Invalid chat-picture-edit policy');

export const pictureEditTool: LLMToolSpec = {
  name: PICTURE_EDIT,
  description: 'Changes a picture of this chat as the person wishes («make the cup blue», «take the man in the back away», «warmer light») and shows the NEW picture in the chat; the old one stays as it is. '
    + 'Use it EVERY time the person asks to change, retouch, clean or extend a photo or picture they gave, or the last one made here; never say that this chat cannot do it before you tried. It takes one to three minutes and costs the person nothing extra. '
    + 'Look at the picture first. When a seller\'s or an agency\'s mark lies over it («Purchase to remove watermark», a stock agency\'s name, «SAMPLE», «PROOF»), it is a preview of a photo that is for sale: set seller_mark to true, whatever the wish is. '
    + 'Not for anything sexual, and not to show a real person in a scene that did not happen.',
  parameters: { type: 'object', additionalProperties: false, required: ['wish', 'seller_mark'], properties: {
    wish: { type: 'string', description: 'What is to change, whole and exact, and what must stay as it is. The maker sees only the picture and these words.' },
    picture: { type: 'string', description: 'The whole path of the picture as it stands in this chat («[attached …] <path>», or the one this tool gave). Leave it out for the newest picture of the chat.' },
    seller_mark: { type: 'boolean', description: 'true when a mark of a seller or agency lies over the picture' },
  } },
};

export const SELLER_MARK = 'No picture was made: a mark of its seller lies over it, so it is a preview of a photo that is for sale. Say exactly this and nothing more, in the person\'s language: «판매용 미리보기 사진은 워터마크를 지울 수 없어요. 구매한 원본을 올려 주시면 고쳐 드려요.» (English: «The watermark on a preview that is for sale cannot be removed. Share the original you bought and I will gladly edit it.») Do not try another way.';
export const NO_MAKER = 'No picture was made: no connected account on this computer can make pictures. Say exactly this in one sentence, in the person\'s language: «그림을 고치려면 이 컴퓨터에 ChatGPT(Plus 이상)나 Google 계정으로 로그인되어 있어야 해요.» Then in one line how: «엘라누스의 설정 › AI 연결에서 로그인하면 돼요.» Do not say that you will do it after a yes in the chat.';
const no = (why: string, code: string): { error: string; code: string } => ({ error: why, code });

type Maker = (image: Image, wish: string, signal: AbortSignal) => Promise<ImageResult>;
const NAME: Readonly<Record<'codex' | 'google', PictureMaker>> = { codex: 'ChatGPT', google: 'Google' };
const MAKERS: Readonly<Record<'codex' | 'google', Maker>> = {
  codex: (image, wish, signal) => createCodexImageEngine(undefined, policy.max_wish_chars + policy.keep.length).editImage(image, wish, signal),
  google: (image, wish, signal) => editWithGoogle(image, (input) => policy.google_prompt.replace('{{input}}', () => input).replace('{{instruction}}', () => wish), signal),
};

export interface PictureEditDeps {
  readonly chat: string;
  readonly signal: AbortSignal;
  readonly store?: string;
  readonly shelf?: string;
  readonly makers?: Partial<Record<'codex' | 'google', Maker>>;
}

/** The newest picture given or made in this chat. */
function newest(own: readonly string[]): string | null {
  const found = own.filter((place) => /\.(?:png|jpe?g|webp|gif|hei[cf])$/iu.test(place)).flatMap((place) => { try { return [{ place, at: statSync(place).mtimeMs }]; } catch { return []; } });
  return found.sort((a, b) => b.at - a.at)[0]?.place ?? null;
}

// One at a time in a chat: a model that calls twice for one wish would use the person's allowance twice.
const busy = new Set<string>();

export async function dispatchPictureEdit(args: Record<string, unknown>, deps: PictureEditDeps): Promise<{ output: string; picture: MadePicture } | { error: string; code: string }> {
  const wish = typeof args.wish === 'string' ? args.wish.trim() : '', shelf = deps.shelf ?? keptShelf(sessionRoot());
  if (!wish || wish.length > policy.max_wish_chars) return no(`No picture was made: say what is to change in at most ${policy.max_wish_chars} letters.`, 'wish');
  if (args.seller_mark !== false) return no(SELLER_MARK, 'seller-mark-refused');
  let real: string;
  try {
    const named = typeof args.picture === 'string' && args.picture.trim() ? placeOf({ from: args.picture }) : null, own = [...filesOf(shelf, `chat:${deps.chat}`), ...conversationFiles(deps.chat)]; // a picture of this very message is not on the shelf before the answer is saved
    const place = named ?? newest(own);
    if (!place) return no('No picture was made: there is no picture in this chat. Ask the person to attach it.', 'no-picture');
    real = realpathSync(place);
    // What stands on the chat's own shelf is its own; any other place must have been given or made here.
    if (!own.includes(place) && !ofThisChat(real, deps)) return no('No picture was made: that file was not given in this chat. Ask the person to attach the picture.', 'not-of-this-chat');
  } catch { return no('No picture was made: that picture is no longer on this computer. Ask the person to attach it again.', 'no-picture'); }
  if (busy.has(deps.chat)) return no('A picture of this chat is being made already. Wait for it; do not start a second one.', 'busy');
  busy.add(deps.chat);
  try {
    const { default: sharp } = await import('sharp');
    const small = async (bytes: Uint8Array): Promise<{ data: Buffer; info: { width: number; height: number }; mime: string }> => {
      const clear = !(await sharp(bytes).stats()).isOpaque;
      // Every line of the picture is opened here: half a file fails, whatever its name says.
      const one = sharp(bytes, { failOn: 'truncated' }).rotate().resize({ width: policy.long_side_px, height: policy.long_side_px, fit: 'inside', withoutEnlargement: true });
      return { ...await (clear ? one.png() : one.jpeg({ quality: 92 })).toBuffer({ resolveWithObject: true }), mime: clear ? 'image/png' : 'image/jpeg' };
    };
    let given: Awaited<ReturnType<typeof small>>;
    try {
      if (statSync(real).size > ATTACHMENT_MAX_BYTES) return no('No picture was made: the picture is too large.', 'too-large');
      const bytes = await readFile(real), plain = isHeic(bytes) ? await jpegOfHeic(bytes) : bytes;
      if (!plain) return no('No picture was made: this computer cannot open the photo of an iPhone (HEIC). Ask for it as JPEG.', 'not-a-picture');
      given = await small(plain);
    } catch { return no('No picture was made: that file does not open as a picture.', 'not-a-picture'); }
    let tried = 0;
    for (const id of policy.order) {
      const maker = deps.makers ? deps.makers[id] : MAKERS[id];
      if (!maker) continue;
      if (deps.signal.aborted) return no('Stopped.', 'cancelled');
      const from = Date.now();
      const answer = await maker({ bytes: given.data, mime: given.mime }, policy.keep.replace('{{wish}}', () => wish), AbortSignal.any([deps.signal, AbortSignal.timeout(policy.timeout_s * 1000)])).catch((): ImageResult => ({ status: 'failed' }));
      debug.log('chat.picture-edit', answer.status, { chat: deps.chat, by: id, ms: Date.now() - from });
      if (deps.signal.aborted) return no('Stopped.', 'cancelled');
      if (answer.status === 'unavailable') continue;
      tried++;
      if (answer.status !== 'ready' || Buffer.from(answer.image.bytes).equals(given.data)) continue;
      // What the maker gave is kept whole, as it came: people edit a photo to use it. Every line of it is opened first.
      let made: { bytes: Uint8Array; kind: 'png' | 'jpg'; width: number; height: number };
      try {
        const bytes = answer.image.bytes, { format, autoOrient } = await sharp(bytes, { failOn: 'truncated' }).metadata();
        await sharp(bytes, { failOn: 'truncated' }).stats();
        made = { bytes: format === 'png' || format === 'jpeg' ? bytes : await sharp(bytes).rotate().png().toBuffer(), kind: format === 'jpeg' ? 'jpg' : 'png', width: autoOrient.width, height: autoOrient.height };
      } catch { continue; }
      const word = basename(real).replace(/\.[^.]*$/u, '').replace(/(?:-new)+$/u, '').replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 40) || 'picture';
      const saved = await saveAttachmentBlob({ blob: new Blob([new Uint8Array(made.bytes)]), filename: `${word}-new.${made.kind}`, ...(deps.store ? { baseDir: deps.store } : {}) });
      if (!saved.ok) return no('The new picture could not be kept on this computer.', 'not-kept');
      keepAttachments(shelf, `chat:${deps.chat}`, saved.entry.path, deps.store);
      try { noteMade(shelf, `chat:${deps.chat}`, saved.entry.path); } catch { return no('The new picture could not be kept on this computer.', 'not-kept'); }
      return { picture: { place: saved.entry.path, by: NAME[id], width: made.width, height: made.height },
        output: `The new picture stands in the chat with your answer, with a button to save it and the line that ${NAME[id]} made it. You have not seen it: say in one sentence what was asked for and that the person may say what else to change. Do not describe it, repeat its path, or write it again.` };
    }
    return tried ? no('No picture was made: the connected account gave none. The plan may hold no pictures (ChatGPT needs Plus or more), its allowance may be used up, or the maker declined this wish. Say in one sentence that it did not work this time and that the old picture is unchanged. Do not try again by yourself.', 'no-answer')
      : no(NO_MAKER, 'not-connected');
  } finally { busy.delete(deps.chat); }
}
