import { buildPromptUserContentFromAttachments } from '../../../../apps/pwa/src/lib/attachment-content.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-FILE-ADDRESS-IS-WHOLE-FOR-EVERY-FILE',
  title: 'Non-image attachments have complete file addresses',
  async run(ctx) {
    ctx.readProduct('apps/pwa/src/lib/attachment-content.ts');
    const cases = [
      { path: 'C:\\Users\\me\\report #1.xlsx', uri: 'file:///C:/Users/me/report%20%231.xlsx' },
      { path: '/tmp/50% off #1.pdf', uri: 'file:///tmp/50%25%20off%20%231.pdf' },
      { path: '/tmp/plain.pdf', uri: 'file:///tmp/plain.pdf' },
    ];
    const blocks = await buildPromptUserContentFromAttachments('Read these', cases.map((item, i) => ({
      id: `file-${i}`, filename: i === 0 ? 'report #1.xlsx' : 'document.pdf',
      mediaType: i === 0 ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf',
      size: 1, downloadUrl: `/v1/attachments/${i}`, path: item.path,
    })), { baseUrl: 'http://sim.invalid' });
    for (let i = 0; i < cases.length; i++) {
      const block = blocks?.[i + 1];
      if (!block || block.type !== 'resource_link' || block.uri !== cases[i]!.uri) {
        return { ok: false, diff: `attachment ${i}: expected resource_link ${cases[i]!.uri}, observed ${JSON.stringify(block)}` };
      }
    }
    ctx.recorder.event('chat.file-addresses', { count: cases.length });
    return { ok: true };
  },
}];
