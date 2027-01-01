// Exercise attachments through the shipped chat Read path, with a deterministic model stub.
import { randomUUID } from 'node:crypto';
import * as XLSX from 'xlsx';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { saveAttachmentBlob, defaultAttachmentBaseDir } from '../../../boot/attachment-store.js';
import { acpApprovalGatedDispatch } from '../../../acp/core-turn-bridge.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { buildReadTool, dispatchRead } from '../../../boot/daemon-tools/read.js';
import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import { buildPromptUserContentFromAttachments } from '../../../../apps/pwa/src/lib/attachment-content.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HWPX-IS-READ',
  title: 'Legacy Hangul attachments receive conversion guidance',
  async run(ctx) {
    ctx.readProduct('src/boot/daemon-tools/read.ts');
    ctx.readProduct('src/extractors.ts');
    ctx.readProduct('src/extractors-hwpx.ts');
    const saved = await saveAttachmentBlob({ blob: new Blob([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])]), filename: 'old.hwp' });
    if (!saved.ok) return simWorldFailure(`expected attachment saved, observed ${saved.reason}`);
    const oldRoot = process.env.ELANOUS_SESSION_ROOT;
    process.env.ELANOUS_SESSION_ROOT = join(ctx.universeRoot, 'sessions');
    try {
      const archive = XLSX.CFB.utils.cfb_new();
      const parts: Record<string, string> = {
        mimetype: 'application/hwp+zip',
        'Contents/content.hpf': '<opf:package xmlns:opf="x"><opf:manifest><opf:item id="b" href="section1.xml"/><opf:item id="a" href="section0.xml"/></opf:manifest><opf:spine><opf:itemref idref="a"/><opf:itemref idref="b"/></opf:spine></opf:package>',
        'Contents/section0.xml': '<hs:sec xmlns:hs="x" xmlns:hp="y"><hp:p><hp:run><hp:t>견적서</hp:t><hp:tbl><hp:tr><hp:tc><hp:cellAddr rowAddr="0" colAddr="0"/><hp:cellSpan colSpan="2"/><hp:subList><hp:p><hp:run><hp:t>품목</hp:t></hp:run></hp:p></hp:subList></hp:tc><hp:tc><hp:cellAddr rowAddr="0" colAddr="2"/><hp:subList><hp:p><hp:run><hp:t>가격</hp:t></hp:run></hp:p></hp:subList></hp:tc></hp:tr><hp:tr><hp:tc><hp:cellAddr rowAddr="1" colAddr="0"/><hp:subList><hp:p><hp:run><hp:t>의자</hp:t></hp:run></hp:p></hp:subList></hp:tc><hp:tc><hp:cellAddr rowAddr="1" colAddr="2"/><hp:subList><hp:p><hp:run><hp:t>3000</hp:t></hp:run></hp:p></hp:subList></hp:tc></hp:tr></hp:tbl><hp:footNote><hp:subList><hp:p><hp:run><hp:t>각주</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:run></hp:p></hs:sec>',
        'Contents/section1.xml': '<hs:sec xmlns:hs="x" xmlns:hp="y"><hp:p><hp:run><hp:t>둘째 장</hp:t></hp:run></hp:p></hs:sec>',
      };
      for (const [name, content] of Object.entries(parts)) XLSX.CFB.utils.cfb_add(archive, name, Buffer.from(content));
      const hwpxBytes = XLSX.CFB.write(archive, { type: 'buffer', fileType: 'zip' }) as Buffer;
      const form = await saveAttachmentBlob({ blob: new Blob([new Uint8Array(hwpxBytes)]), filename: 'form.hwpx' });
      if (!form.ok) return simWorldFailure(`expected HWPX attachment, observed ${form.reason}`);
      try {
        const formSession = randomUUID(), signal = new AbortController().signal;
        const question = 'What is the price of the chair?';
        const blocks = await buildPromptUserContentFromAttachments(question, [{ ...form.entry, downloadUrl: `/v1/attachments/${form.entry.id}` }], { baseUrl: 'http://sim.invalid' });
        if (!blocks) return simWorldFailure('expected HWPX attachment blocks, observed none');
        const dispatch = acpApprovalGatedDispatch({ sessionId: formSession, promptBlocks: blocks, isAborted: () => false, requestApproval: async () => 'deny' } as unknown as AcpTurnContext,
          (name, args) => name === 'Read' ? dispatchRead(args, { cwd: ctx.universeRoot, sessionId: formSession, signal }) : Promise.reject(new Error(`unexpected tool ${name}`)), signal);
        let extracted = '';
        const result = await runCoreTurn({ sessionId: formSession, userText: question, messages: [{ role: 'user', content: question }], signal, callbacks: {}, tools: [buildReadTool()], dispatchTool: dispatch }, {
          stream: async (_messages, handlers) => {
            const read = await handlers.dispatchTool('Read', { file_path: form.entry.path }, { callId: 'hwpx-read' });
            extracted = String((read as { content?: unknown })?.content ?? '');
            return extracted.match(/R2C1: 의자 \| R2C3: (\d+)/)?.[1] ?? 'Price not found';
          },
        });
        const expectedForm = '견적서\nR1C1: 품목 | R1C3: 가격\nR2C1: 의자 | R2C3: 3000\n각주\n둘째 장';
        if (extracted !== expectedForm) return simWorldFailure(`expected ordered HWPX text ${JSON.stringify(expectedForm)}, observed ${JSON.stringify(extracted)}`);
        if (result.finalText !== '3000') return simWorldFailure(`expected chair price 3000, observed ${JSON.stringify(result.finalText)}`);
      } finally { rmSync(join(defaultAttachmentBaseDir(), form.entry.id), { recursive: true, force: true }); }
      for (const [name, extra, expected] of [
        ['protected.hwpx', { 'META-INF/manifest.xml': '<m:manifest xmlns:m="x"><m:encryption-data/></m:manifest>' }, 'password-protected'],
        ['oversized.hwpx', { 'large.txt': 'x'.repeat(20 * 1024 * 1024 + 1) }, 'expanded size limit'],
      ] as const) {
        const zip = XLSX.CFB.utils.cfb_new();
        for (const [path, text] of Object.entries({ ...parts, ...extra })) XLSX.CFB.utils.cfb_add(zip, path, Buffer.from(text));
        const bytes = XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip', compression: true }) as Buffer;
        const attachment = await saveAttachmentBlob({ blob: new Blob([new Uint8Array(bytes)]), filename: name });
        if (!attachment.ok) return simWorldFailure(`expected ${name} saved, observed ${attachment.reason}`);
        try {
          const sessionId = randomUUID(), signal = new AbortController().signal;
          const blocks = await buildPromptUserContentFromAttachments('Read this', [{ ...attachment.entry, downloadUrl: `/v1/attachments/${attachment.entry.id}` }], { baseUrl: 'http://sim.invalid' });
          if (!blocks) return simWorldFailure(`expected ${name} attachment blocks, observed none`);
          const dispatch = acpApprovalGatedDispatch({ sessionId, promptBlocks: blocks, isAborted: () => false, requestApproval: async () => 'deny' } as unknown as AcpTurnContext,
            (tool, args) => tool === 'Read' ? dispatchRead(args, { cwd: ctx.universeRoot, sessionId, signal }) : Promise.reject(new Error(`unexpected tool ${tool}`)), signal);
          let observed = '';
          try { observed = JSON.stringify(await dispatch('Read', { file_path: attachment.entry.path }, { callId: name })); }
          catch (error) { observed = String(error); }
          if (!observed.includes(expected)) return simWorldFailure(`expected ${name} to report ${expected}, observed ${observed}`);
        } finally { rmSync(join(defaultAttachmentBaseDir(), attachment.entry.id), { recursive: true, force: true }); }
      }
      const sessionId = randomUUID();
      const question = 'How can I read this old document?';
      const blocks = await buildPromptUserContentFromAttachments(question, [{ ...saved.entry, downloadUrl: `/v1/attachments/${saved.entry.id}` }], { baseUrl: 'http://sim.invalid' });
      if (!blocks) return simWorldFailure('expected attachment blocks, observed none');
      const signal = new AbortController().signal;
      const dispatch = acpApprovalGatedDispatch({ sessionId, promptBlocks: blocks, isAborted: () => false, requestApproval: async () => 'deny' } as unknown as AcpTurnContext,
        (name, args) => name === 'Read' ? dispatchRead(args, { cwd: ctx.universeRoot, sessionId, signal }) : Promise.reject(new Error(`unexpected tool ${name}`)), signal);
      const turn = await runCoreTurn({ sessionId, userText: question, messages: [{ role: 'user', content: question }], signal, callbacks: {}, tools: [buildReadTool()], dispatchTool: dispatch }, {
        stream: async (_messages, handlers) => {
          const result = await handlers.dispatchTool('Read', { file_path: saved.entry.path }, { callId: 'legacy-read' });
          return String((result as { content?: unknown })?.content ?? '');
        },
      });
      const expected = 'This is a legacy .hwp document. Please save it as .hwpx in Hangul and attach the .hwpx file instead.';
      ctx.recorder.event('hwp.legacy', { response: turn.finalText });
      return turn.finalText === expected ? { ok: true } : simWorldFailure(`expected ${JSON.stringify(expected)}, observed ${JSON.stringify(turn.finalText)}`);
    } catch (error) {
      return simWorldFailure(`expected readable HWPX or legacy conversion guidance, observed error ${String(error)}`);
    } finally {
      if (oldRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = oldRoot;
      rmSync(join(defaultAttachmentBaseDir(), saved.entry.id), { recursive: true, force: true });
    }
  },
}];
