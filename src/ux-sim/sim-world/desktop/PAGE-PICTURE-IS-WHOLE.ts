// PAGE-PICTURE-IS-WHOLE — 12-29: a card with the first picture of a web page came out as a gray block and was called done, because the model
// wrote the photo's data itself. The real tool of the chat, the real store and the real door the chat page reads through; a made-up photo.
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { withPagePictures } from '../../../acp/page-pictures.js';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { rememberConversationAttachments } from '../../../browser-shared/browser-file-authority.js';
import { CHAT_FILE_PATH, handleChatFile } from '../../../nexus/api/chat-file-route.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'PAGE-PICTURE-IS-WHOLE';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A photo asked into a page is there whole, and a page without its photo says so',
  async run(ctx) {
    const fail = (reason: string) => simWorldFailure(reason, id);
    mkdirSync(join(ctx.universeRoot, 'photos'), { recursive: true });
    const folder = realpathSync(join(ctx.universeRoot, 'photos')), chat = `picture-chat-${ctx.seed}`, surface = toolSurface('chat');
    const photo = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#b5402a' } }).jpeg().toBuffer();
    writeFileSync(join(folder, 'kimchi.jpg'), photo); writeFileSync(join(folder, 'half.jpg'), photo.subarray(0, photo.length >> 1)); writeFileSync(join(folder, 'private.jpg'), photo);
    rememberConversationAttachments(chat, ['kimchi.jpg', 'half.jpg'].map((name) => ({ type: 'image', uri: pathToFileURL(join(folder, name)).href })));
    const take = async (name: string, more: object = {}) => await surface.dispatch('PagePicture', { from: join(folder, name) }, { sessionId: chat, ...more } as never) as { output: string; address?: string };
    const read = (session: string) => async (address: string): Promise<string | null> => {
      const answer = await handleChatFile(new Request(`http://127.0.0.1${CHAT_FILE_PATH}?${new URLSearchParams({ session, path: fileURLToPath(address) })}`));
      return answer.ok ? `data:${answer.headers.get('content-type')};base64,${Buffer.from(await answer.arrayBuffer()).toString('base64')}` : null;
    };
    const taken = await take('kimchi.jpg');
    if (!taken.address) return fail(`the photo was not taken: ${taken.output}`);
    try {
      const card = `<!doctype html><html><body><img src="${taken.address}"></body></html>`;
      const drawn = await withPagePictures(card, read(chat));
      const data = /src="data:image\/jpeg;base64,([^"]+)"/u.exec(drawn.html)?.[1];
      if (drawn.missing || !data) return fail('the page was drawn without its photo');
      const seen = await sharp(Buffer.from(data, 'base64'), { failOn: 'truncated' }).stats();
      if (Math.abs(seen.channels[0]!.mean - 0xb5) > 6 || seen.channels[0]!.stdev > 6) return fail('the photo in the page is not the photo that was asked for');
      if ((await withPagePictures(card, read(`${chat}-other`))).missing !== 1) return fail('another chat got the photo, or its page did not say that it is missing');
      if ((await take('private.jpg')).address) return fail('a picture of this computer that nobody gave in this chat was taken without a question');
      if ((await take('half.jpg')).address) return fail('half a photo was called a photo');
      for (const who of [{ appDeploymentSession: 'member' }, { appDeploymentSession: 'anonymous' }, { requestOrigin: 'external-agent' }])
        if ((await take('kimchi.jpg', who)).address) return fail(`${JSON.stringify(who)} took a file of this computer`);
      const typed = await withPagePictures(`<img src="data:image/jpeg;base64,${photo.toString('base64').slice(0, 1200)}">`, read(chat));
      if (typed.missing !== 1 || typed.html.includes('base64')) return fail('photo data written by hand was drawn, or not said');
      return { ok: true };
    } finally { rmSync(dirname(fileURLToPath(taken.address)), { recursive: true, force: true }); }
  },
}];
