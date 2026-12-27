// CHAT-ATTACHED-FILE-SURVIVES-RESTART — production chat Read across a service restart.
// Only the attachment event is synthetic; the ACP turn, approval bridge and Read
// dispatcher are the shipped path. The child process is the restarted service.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveAttachmentBlob, defaultAttachmentBaseDir } from '../../../boot/attachment-store.js';
import { acpApprovalGatedDispatch } from '../../../acp/core-turn-bridge.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { buildReadTool, dispatchRead } from '../../../boot/daemon-tools/read.js';
import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import { buildPromptUserContentFromAttachments } from '../../../../apps/pwa/src/lib/attachment-content.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TABLE = 'fruit,count\napple,7\n';
const QUESTION = 'What is in the attached table?';

function restartedRead(path: string, sessionId: string, root: string): { content?: string; denied?: boolean; reason?: string } {
  const code = `
    import { dispatchRead } from './src/boot/daemon-tools/read.ts';
    try {
      const r = await dispatchRead({ file_path: process.env.SCENE_FILE }, {
        cwd: process.env.SCENE_CWD, sessionId: process.env.SCENE_SESSION,
        signal: new AbortController().signal
      });
      console.log(JSON.stringify({ content: r.content }));
    } catch (error) {
      console.log(JSON.stringify({ denied: error?.kind === 'path-traversal', reason: String(error?.message ?? error) }));
    }
  `;
  const child = Bun.spawnSync([process.execPath, '-e', code], {
    env: { ...process.env, SCENE_FILE: path, SCENE_CWD: root, SCENE_SESSION: sessionId },
    stdout: 'pipe', stderr: 'pipe',
  });
  assert.equal(child.exitCode, 0, child.stderr.toString());
  return JSON.parse(child.stdout.toString()) as { content?: string; denied?: boolean; reason?: string };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-ATTACHED-FILE-SURVIVES-RESTART',
  title: 'Attached table remains conversation-bound across service restart',
  async run(ctx) {
    ctx.readProduct('src/boot/daemon-tools/read.ts');
    ctx.readProduct('src/browser-shared/browser-file-authority.ts');
    const failures: string[] = [];
    const sessionId = `scene-chat-${randomUUID()}`;
    const root = ctx.universeRoot;
    const saved = await saveAttachmentBlob({ blob: new Blob([TABLE], { type: 'text/csv' }), filename: 'fruit.csv' });
    if (!saved.ok) return simWorldFailure(`attachment event failed: ${saved.reason}`);
    const attachmentFolder = join(defaultAttachmentBaseDir(), saved.entry.id);
    const oldSessionRoot = process.env.ELANOUS_SESSION_ROOT;
    process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
    try {
      const blocks = await buildPromptUserContentFromAttachments(
        QUESTION, [{ ...saved.entry, downloadUrl: `/v1/attachments/${saved.entry.id}` }],
        { baseUrl: 'http://sim.invalid' },
      );
      if (!blocks) return simWorldFailure('attachment event produced no prompt blocks');
      const signal = new AbortController().signal;
      const dispatch = acpApprovalGatedDispatch(
        { sessionId, promptBlocks: blocks, isAborted: () => false, requestApproval: async () => 'deny' } as unknown as AcpTurnContext,
        (name, args) => name === 'Read'
          ? dispatchRead(args, { cwd: root, sessionId, signal })
          : Promise.reject(new Error(`unexpected tool ${name}`)), signal,
      );
      const firstTurn = await runCoreTurn(
        { sessionId, userText: QUESTION, messages: [{ role: 'user', content: QUESTION }], signal, callbacks: {}, tools: [buildReadTool()], dispatchTool: dispatch },
        {
          // The brain is fake, but it can only answer from the real Read result.
          stream: async (_messages, handlers) => {
            const result = await handlers.dispatchTool('Read', { file_path: saved.entry.path }, { callId: 'attached-table-first' });
            const content = (result as { content?: unknown })?.content;
            if (typeof content !== 'string') throw new Error('attached table read failed');
            return content;
          },
        },
      );
      if (firstTurn.finalText !== TABLE) failures.push(`first read expected ${JSON.stringify(TABLE)}, got ${JSON.stringify(firstTurn.finalText)}`);

      // A fresh process is the service restart and this is the second question.
      // It has no in-memory authority; only the persisted conversation record can pass.
      const afterRestart = restartedRead(saved.entry.path, sessionId, root);
      if (afterRestart.content !== TABLE) failures.push(`restart read expected ${JSON.stringify(TABLE)}, got ${JSON.stringify(afterRestart)}`);

      // E1a: editing the record by hand is refused for the pinned reason.
      writeFileSync(saved.entry.path, 'fruit,count\napple,8\n');
      const edited = restartedRead(saved.entry.path, sessionId, root);
      if (!edited.denied || !edited.reason?.includes('attachment has changed')) failures.push(`edited attachment was not pinned: ${JSON.stringify(edited)}`);
      writeFileSync(saved.entry.path, TABLE);

      // E1b: replacing the file at the same path is refused for the pinned reason.
      unlinkSync(saved.entry.path);
      writeFileSync(saved.entry.path, TABLE);
      const replaced = restartedRead(saved.entry.path, sessionId, root);
      if (!replaced.denied || !replaced.reason?.includes('attachment has changed')) failures.push(`replaced attachment was not pinned: ${JSON.stringify(replaced)}`);

      ctx.recorder.event('chat.attached-file-survives-restart', {
        sameConversation: afterRestart.content === TABLE,
        anotherQuestion: true,
        editedDenied: edited.denied === true && edited.reason?.includes('attachment has changed') === true,
        replacedDenied: replaced.denied === true && replaced.reason?.includes('attachment has changed') === true,
      });
      return failures.length === 0 ? { ok: true } : simWorldFailure(`attached table did not survive restart: ${failures.join(' | ')}`);
    } catch (error) {
      return simWorldFailure(`attached table did not survive restart: ${String(error)}`);
    } finally {
      if (oldSessionRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT;
      else process.env.ELANOUS_SESSION_ROOT = oldSessionRoot;
      rmSync(attachmentFolder, { recursive: true, force: true });
    }
  },
}];
