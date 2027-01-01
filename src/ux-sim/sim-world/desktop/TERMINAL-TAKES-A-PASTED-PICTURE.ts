// A terminal's picture must land on its host and its path must be typed, not executed.
import { readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { handleAttachmentUpload } from '../../../nexus/api/meta-api.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'TERMINAL-TAKES-A-PASTED-PICTURE';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A terminal receives a picture path without executing it',
  async run(ctx) {
    const fail = (reason: string) => simWorldFailure(reason, id);
    // Import at run time so the first, red scene reports a product absence.
    const modulePath = '../../../../apps/pwa/src/components/terminal/terminal-picture';
    let picture: typeof import('../../../../apps/pwa/src/components/terminal/terminal-picture');
    try { picture = await import(modulePath); } catch { return fail('terminal picture intake is absent'); }
    const paths: string[] = []; const typed: string[] = []; const status: string[] = [];
    let uploads = 0;
    const upload = async (file: File) => {
      uploads++;
      const form = new FormData(); form.append('file', file);
      const response = await handleAttachmentUpload(new Request('http://localhost/v1/attachments', {
        method: 'POST', headers: { authorization: 'Bearer scene-token' }, body: form,
      }), { bearerToken: 'scene-token' });
      const body = await response.json() as { path?: string; error?: string };
      if (!response.ok || !body.path) throw new Error(body.error ?? 'upload failed');
      paths.push(body.path); return body.path;
    };
    const png = new File([new Uint8Array([137, 80, 78, 71])], `picture ${ctx.seed}.png`, { type: 'image/png' });
    try {
      const intake = picture.createTerminalPictureIntake({ canType: () => true, upload, type: (s: string) => typed.push(s), status: (s: string) => status.push(s) });
      await intake.picture(png);
      if (paths.length !== 1 || readFileSync(paths[0]!).compare(Buffer.from([137, 80, 78, 71])) !== 0) return fail('pasted picture not stored on host');
      if (typed[0] !== `'${paths[0]}'` || typed[0]?.includes('\n')) return fail('path was not shell quoted without Enter');
      await intake.picture(png);
      if (typed[1] !== `'${paths[1]}'`) return fail('library picture did not type its path');
      const deniedForm = new FormData(); deniedForm.append('file', png);
      const deniedResponse = await handleAttachmentUpload(new Request('http://localhost/v1/attachments', {
        method: 'POST', headers: { authorization: 'Bearer wrong' }, body: deniedForm,
      }), { bearerToken: 'scene-token' });
      if (deniedResponse.ok || (await deniedResponse.text()).includes('/tmp/elanous-attachments')) return fail('unauthorized caller got an upload or path');
      const before = uploads;
      const denied = picture.createTerminalPictureIntake({ canType: () => false, upload, type: (s: string) => typed.push(s), status: (s: string) => status.push(s) });
      await denied.picture(png);
      if (uploads !== before || typed.length !== 2) return fail('read-only caller uploaded or typed');
      const read = (types: string[], files: File[], text = '') => picture.readPaste({ types, files, getData: (type: string) => type === 'text/plain' ? text : '<img>' });
      const both = read(['text/plain', 'Files'], [png], 'two words');
      if (both.pictures.length || !both.left) return fail('text paste intercepted, or the picture left out silently');
      if (read(['text/html', 'Files'], [png]).pictures[0] !== png) return fail('a picture copied on a web page did nothing');
      if (read(['text/plain', 'Files'], [png], png.name).pictures[0] !== png) return fail('a picture file copied in Finder typed only its name');
      if (read(['text/plain', 'text/uri-list', 'Files'], [png], 'https://example.com/a.png').pictures[0] !== png) return fail('a picture copied in Safari typed only its address');
      // ssh in front of the shell: a path of this computer is a dead one there.
      const beforeSsh = uploads;
      const ssh = picture.createTerminalPictureIntake({ canType: () => true, upload, type: (s: string) => typed.push(s), status: (s: string) => status.push(s), elsewhere: async () => true });
      await ssh.picture(png);
      if (uploads !== beforeSsh || typed.length !== 2) return fail('a dead path was typed into ssh');
      if (status.at(-1) !== 'A picture cannot be sent here.') return fail('the refusal under ssh was not said');
      const broken = picture.createTerminalPictureIntake({ canType: () => true, upload: async () => { throw new Error('offline'); }, type: (s: string) => typed.push(s), status: (s: string) => status.push(s) });
      await broken.picture(png);
      if (typed.length !== 2 || !status.some((s) => s.includes('offline'))) return fail('upload failure was not shown or typed something');
      ctx.recorder.event('desktop.terminal-picture.check', { seed: ctx.seed, uploaded: paths.length });
      return { ok: true };
    } finally { for (const path of paths) rmSync(dirname(path), { recursive: true, force: true }); }
  },
}];
