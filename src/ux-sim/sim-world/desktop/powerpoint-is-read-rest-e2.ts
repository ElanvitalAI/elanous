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
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POWERPOINT-IS-READ-REST-E2',
  title: 'Password-protected PowerPoint attachments receive clear guidance',
  async run(ctx) {
    ctx.readProduct('src/boot/daemon-tools/read.ts');
    const cfb = XLSX.CFB.utils.cfb_new();
    XLSX.CFB.utils.cfb_add(cfb, 'EncryptionInfo', Buffer.from('synthetic encryption metadata'));
    XLSX.CFB.utils.cfb_add(cfb, 'EncryptedPackage', Buffer.from('synthetic encrypted contents'));
    const bytes = XLSX.CFB.write(cfb, { type: 'buffer', fileType: 'cfb' }) as Buffer;
    const oldRoot = process.env.ELANOUS_SESSION_ROOT;
    process.env.ELANOUS_SESSION_ROOT = join(ctx.universeRoot, 'sessions');
    try {
      for (const [label, data] of [
        ['small', bytes],
        ['at-limit', Buffer.concat([bytes, Buffer.alloc(10 * 1024 * 1024 - bytes.length)])],
      ] as const) {
        const saved = await saveAttachmentBlob({ blob: new Blob([new Uint8Array(data)]), filename: 'protected.pptx' });
        if (!saved.ok) return simWorldFailure(`${label} attachment save failed: ${saved.reason}`);
        try {
          const sessionId = randomUUID(), signal = new AbortController().signal;
          const question = 'Read this deck';
          const blocks = await buildPromptUserContentFromAttachments(question, [{ ...saved.entry, downloadUrl: `/v1/attachments/${saved.entry.id}` }], { baseUrl: 'http://sim.invalid' });
          if (!blocks) return simWorldFailure('missing attachment blocks');
          const dispatch = acpApprovalGatedDispatch({ sessionId, promptBlocks: blocks, isAborted: () => false, requestApproval: async () => 'deny' } as unknown as AcpTurnContext,
            (name, args) => name === 'Read' ? dispatchRead(args, { cwd: ctx.universeRoot, sessionId, signal }) : Promise.reject(new Error(`unexpected tool ${name}`)), signal);
          const turn = await runCoreTurn({ sessionId, userText: question, messages: [{ role: 'user', content: question }], signal, callbacks: {}, tools: [buildReadTool()], dispatchTool: dispatch }, {
            stream: async (_messages, handlers) => {
              try {
                const read = await handlers.dispatchTool('Read', { file_path: saved.entry.path }, { callId: 'protected-deck' });
                return String((read as { content?: unknown })?.content ?? '');
              } catch (error) { return error instanceof Error ? error.message : String(error); }
            },
          });
          const expected = 'This PowerPoint deck is password-protected, so its contents cannot be read. Please provide a valid password to the owner or attach an unlocked copy.';
          if (!turn.finalText.includes(expected)) return simWorldFailure(`${label}: expected password guidance in final answer, observed ${JSON.stringify(turn.finalText)}`);
        } finally { rmSync(join(defaultAttachmentBaseDir(), saved.entry.id), { recursive: true, force: true }); }
      }
      const over = await saveAttachmentBlob({ blob: new Blob([new Uint8Array(10 * 1024 * 1024 + 1)]), filename: 'too-large.pptx' });
      if (over.ok) { rmSync(join(defaultAttachmentBaseDir(), over.entry.id), { recursive: true, force: true }); return simWorldFailure('over-limit attachment was accepted'); }
      if (over.reason !== 'too-large') return simWorldFailure(`expected over-limit refusal, observed ${over.reason}`);
      return { ok: true };
    } finally {
      if (oldRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = oldRoot;
    }
  },
}];
