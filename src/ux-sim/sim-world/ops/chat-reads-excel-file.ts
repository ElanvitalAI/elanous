// Drive the attachment composer, ACP authorization, actual Read and chat turn.
import * as XLSX from 'xlsx';
import { randomUUID } from 'node:crypto';
import { buildPromptUserContentFromAttachments } from '../../../../apps/pwa/src/lib/attachment-content.js';
import { acpApprovalGatedDispatch } from '../../../acp/core-turn-bridge.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { saveAttachmentBlob } from '../../../boot/attachment-store.js';
import { buildReadTool, dispatchRead } from '../../../boot/daemon-tools/read.js';
import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-READS-EXCEL-FILE',
  title: 'Chat reads a quotation spreadsheet',
  async run(ctx) {
    try {
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Item', 'Amount'], ['Total', 43750]]), 'Quote');
      const blob = new Blob([XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })]);
      const saved = await saveAttachmentBlob({ blob, filename: 'quote.xlsx', baseDir: ctx.universeRoot });
      if (!saved.ok) throw new Error(saved.reason);
      const question = 'What is the total?';
      const blocks = await buildPromptUserContentFromAttachments(question, [{ ...saved.entry, downloadUrl: `/v1/attachments/${saved.entry.id}` }], { baseUrl: 'http://local' });
      const sessionId = randomUUID(), signal = new AbortController().signal;
      const dispatch = acpApprovalGatedDispatch({ sessionId, promptBlocks: blocks, isAborted: () => false, requestApproval: async () => 'deny' } as unknown as AcpTurnContext,
        (name, args) => name === 'Read' ? dispatchRead(args, { cwd: ctx.universeRoot, sessionId, signal }) : Promise.reject(new Error('unexpected tool')), signal);
      const turn = await runCoreTurn({ sessionId, userText: question, messages: [{ role: 'user', content: question }], signal, callbacks: {}, tools: [buildReadTool()], dispatchTool: dispatch }, {
        // The model is the only fake: derive its answer from the actual tool result, never from the fixture.
        stream: async (_messages, handlers) => {
          const result = await handlers.dispatchTool('Read', { file_path: saved.entry.path }, { callId: 'read-quote' });
          const content = (result as { content?: unknown })?.content;
          if (typeof content !== 'string') throw new Error('read failed');
          const amount = /^B2: (\d+)$/m.exec(content)?.[1];
          if (!amount) throw new Error('total missing from tool result');
          return `The total is ${amount}.`;
        },
      });
      if (turn.finalText !== 'The total is 43750.') return simWorldFailure(`unexpected answer: ${turn.finalText}`);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`spreadsheet value did not reach answer: ${String(error)}`);
    }
  },
}];
