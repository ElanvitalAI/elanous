import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { saveAttachmentBlob, defaultAttachmentBaseDir } from '../../../boot/attachment-store.js';
import { acpApprovalGatedDispatch } from '../../../acp/core-turn-bridge.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { buildReadTool, dispatchRead } from '../../../boot/daemon-tools/read.js';
import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import { buildPromptUserContentFromAttachments } from '../../../../apps/pwa/src/lib/attachment-content.js';
import { simWorldScenarios as protectedScenes } from './powerpoint-is-read-rest-e2.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POWERPOINT-IS-READ', title: 'A deck is read in presentation order',
  async run(ctx) {
    ctx.readProduct('src/boot/daemon-tools/read.ts');
    ctx.readProduct('src/extractors.ts');
    ctx.readProduct('src/extractors-pptx.ts');
    const zip = XLSX.CFB.utils.cfb_new();
    const parts: Record<string, string> = {
      'ppt/presentation.xml': '<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId id="1" r:id="r1"/><p:sldId id="2" r:id="r2"/><p:sldId id="3" r:id="r3"/><p:sldId id="4" r:id="r4"/></p:sldIdLst></p:presentation>',
      'ppt/_rels/presentation.xml.rels': '<Relationships>' + [4, 2, 1, 3].map((n, i) => `<Relationship Id="r${i+1}" Type="x/slide" Target="slides/slide${n}.xml"/>`).join('') + '</Relationships>',
      'ppt/slides/_rels/slide1.xml.rels': '<Relationships><Relationship Id="notes" Type="x/notesSlide" Target="../notesSlides/notesSlide7.xml"/></Relationships>',
      'ppt/notesSlides/notesSlide7.xml': '<p:notes xmlns:p="p" xmlns:a="a"><p:sp><p:ph type="body"/><a:p><a:r><a:t>Release is Friday</a:t></a:r></a:p></p:sp></p:notes>',
    };
    for (const [i, n] of [4, 2, 1, 3].entries()) parts[`ppt/slides/slide${n}.xml`] = `<p:sld xmlns:p="p" xmlns:a="a"${i === 1 ? ' show="0"' : ''}><p:spTree><p:sp><p:ph type="title"/><a:p><a:r><a:t>Title ${i+1}</a:t></a:r></a:p></p:sp>${i === 2 ? '<p:graphicFrame><a:tbl><a:tr><a:tc><a:p><a:r><a:t>Chair</a:t></a:r></a:p></a:tc><a:tc><a:p><a:r><a:t>3000</a:t></a:r></a:p></a:tc></a:tr></a:tbl></p:graphicFrame><p:pic/>' : ''}</p:spTree></p:sld>`;
    for (const [name, content] of Object.entries(parts)) XLSX.CFB.utils.cfb_add(zip, name, Buffer.from(content));
    const bytes = XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip' }) as Buffer;
    const saved = await saveAttachmentBlob({ blob: new Blob([new Uint8Array(bytes)]), filename: 'deck.pptx' });
    if (!saved.ok) return simWorldFailure(`expected deck attachment, observed ${saved.reason}`);
    const oldRoot = process.env.ELANOUS_SESSION_ROOT; process.env.ELANOUS_SESSION_ROOT = join(ctx.universeRoot, 'sessions');
    try {
      const sessionId = randomUUID(), signal = new AbortController().signal, question = 'What is the chair price on slide 3?';
      const blocks = await buildPromptUserContentFromAttachments(question, [{ ...saved.entry, downloadUrl: `/v1/attachments/${saved.entry.id}` }], { baseUrl: 'http://sim.invalid' });
      if (!blocks) return simWorldFailure('expected attachment blocks, observed none');
      const dispatch = acpApprovalGatedDispatch({ sessionId, promptBlocks: blocks, isAborted: () => false, requestApproval: async () => 'deny' } as unknown as AcpTurnContext, (name, args) => name === 'Read' ? dispatchRead(args, { cwd: ctx.universeRoot, sessionId, signal }) : Promise.reject(new Error(`unexpected ${name}`)), signal);
      let observed = '';
      const turn = await runCoreTurn({ sessionId, userText: question, messages: [{ role: 'user', content: question }], signal, callbacks: {}, tools: [buildReadTool()], dispatchTool: dispatch }, { stream: async (_messages, handlers) => {
        const read = await handlers.dispatchTool('Read', { file_path: saved.entry.path }, { callId: 'deck' });
        observed = String((read as { content?: unknown }).content ?? '');
        return observed.includes('Chair | 3000') ? 'The chair costs 3000.' : 'I cannot find the price.';
      } });
      for (const expected of ['1. Title 1', '2. Title 2 [hidden]', '# Slide 3', 'Chair | 3000', 'Release is Friday', 'Pictures: 1 (not read)']) if (!observed.includes(expected)) return simWorldFailure(`expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      if (!turn.finalText.includes('3000')) return simWorldFailure(`expected slide 3 price 3000, observed ${JSON.stringify(turn.finalText)}`);
      const bomb = XLSX.CFB.utils.cfb_new();
      XLSX.CFB.utils.cfb_add(bomb, 'huge', Buffer.alloc(21 * 1024 * 1024));
      const bombBytes = XLSX.CFB.write(bomb, { type: 'buffer', fileType: 'zip', compression: true }) as Buffer;
      const oversized = await saveAttachmentBlob({ blob: new Blob([new Uint8Array(bombBytes)]), filename: 'bomb.pptx' });
      if (!oversized.ok) return simWorldFailure(`expected compressed bomb saved, observed ${oversized.reason}`);
      try {
        // The shipped Read tool is exercised with an authorized conversation attachment.
        const bombId = randomUUID();
        const bombBlocks = await buildPromptUserContentFromAttachments('Read this deck', [{ ...oversized.entry, downloadUrl: `/v1/attachments/${oversized.entry.id}` }], { baseUrl: 'http://sim.invalid' });
        const bombDispatch = acpApprovalGatedDispatch({ sessionId: bombId, promptBlocks: bombBlocks, isAborted: () => false, requestApproval: async () => 'deny' } as unknown as AcpTurnContext, (name, args) => name === 'Read' ? dispatchRead(args, { cwd: ctx.universeRoot, sessionId: bombId, signal }) : Promise.reject(new Error(name)), signal);
        let error = '';
        try { await bombDispatch('Read', { file_path: oversized.entry.path }); } catch (e) { error = String(e); }
        if (!error.includes('expanded size limit')) return simWorldFailure(`expected expanded size refusal, observed ${JSON.stringify(error)}`);
      } finally { rmSync(join(defaultAttachmentBaseDir(), oversized.entry.id), { recursive: true, force: true }); }
      const protectedResult = await protectedScenes[0]!.run(ctx);
      if (!protectedResult.ok) return protectedResult;
      return { ok: true };
    } finally { rmSync(join(defaultAttachmentBaseDir(), saved.entry.id), { recursive: true, force: true }); if (oldRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = oldRoot; }
  },
}];
