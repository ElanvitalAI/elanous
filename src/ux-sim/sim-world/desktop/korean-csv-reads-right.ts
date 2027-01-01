import { writeFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { saveAttachmentBlob, defaultAttachmentBaseDir } from '../../../boot/attachment-store.js';
import { acpApprovalGatedDispatch } from '../../../acp/core-turn-bridge.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { join } from 'node:path';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { READ_MAX_BYTES } from '../../../boot/daemon-tools/read.js';
import { readText } from '../../../extractors.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'KOREAN-CSV-READS-RIGHT', title: 'A Korean CSV reads the same in chat',
  async run(ctx) {
    ctx.readProduct('src/boot/daemon-tools/read.ts');
    ctx.readProduct('src/extractors.ts');
    const surface = toolSurface('readonly');
    const signal = new AbortController().signal;
    const read = async (path: string, progress = false) => surface.dispatch('Read', { file_path: path }, { cwd: ctx.universeRoot, signal, ...(progress ? { sessionId: 'sim', emitFeedback: () => {} } : {}) }) as Promise<{ content: string; encoding?: string; truncated: boolean }>;
    const expected = '품목,수량\n똠,10\n';
    const samples: [string, Buffer, string | undefined][] = [
      ['utf8', Buffer.from(expected), undefined],
      ['bom', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(expected)]), undefined],
      ['cp949', Buffer.from('c7b0b8f12cbcf6b7ae0a8c632c31300a', 'hex'), 'cp949'],
      ['utf16le', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(expected, 'utf16le')]), 'utf-16le'],
      ['utf16be', Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(expected, 'utf16le').swap16()]), 'utf-16be'],
    ];
    try {
      for (const [name, bytes, encoding] of samples) {
        const path = join(ctx.universeRoot, `${name}.csv`); writeFileSync(path, bytes);
        const got = await read(path);
        if (got.content !== expected || got.encoding !== encoding) return simWorldFailure(`${name}: expected text ${JSON.stringify(expected)} encoding ${encoding}, observed ${JSON.stringify(got)}`);
        const attachment = await readText(path);
        if (attachment.text !== expected || (attachment.meta?.encoding as string | undefined) !== encoding) return simWorldFailure(`${name} attachment: expected text ${JSON.stringify(expected)} encoding ${encoding}, observed ${JSON.stringify(attachment)}`);
      }
      const saved = await saveAttachmentBlob({ blob: new Blob([new Uint8Array(Buffer.from('c7b0b8f12cbcf6b7ae0a8c632c31300a', 'hex'))]), filename: 'bank.csv' });
      if (!saved.ok) return simWorldFailure(`expected bank attachment saved, observed ${saved.reason}`);
      try {
        const sessionId = randomUUID();
        const turn = acpApprovalGatedDispatch({ sessionId, promptBlocks: [{ type: 'text', text: 'What is in this bank export?' }, { type: 'resource_link', name: 'bank.csv', uri: `file://${saved.entry.path}` }], isAborted: () => false, requestApproval: async () => 'deny' } as unknown as AcpTurnContext,
          (name, args) => surface.dispatch(name, args, { cwd: ctx.universeRoot, signal, sessionId }), signal);
        const attached = await turn('Read', { file_path: saved.entry.path }) as { content: string; encoding?: string };
        if (attached.content !== expected || attached.encoding !== 'cp949') return simWorldFailure(`attached bank export: expected ${JSON.stringify(expected)} cp949, observed ${JSON.stringify(attached)}`);
      } finally { rmSync(join(defaultAttachmentBaseDir(), saved.entry.id), { recursive: true, force: true }); }
      const cut = join(ctx.universeRoot, 'cut.csv');
      writeFileSync(cut, Buffer.concat([Buffer.alloc(READ_MAX_BYTES - 1, 0x61), Buffer.from('한') ]));
      for (const progress of [false, true]) {
        const got = await read(cut, progress);
        if (!got.truncated || got.encoding !== undefined || got.content.length !== READ_MAX_BYTES - 1 || !got.content.endsWith('a')) return simWorldFailure(`cut: expected complete UTF-8 with ${READ_MAX_BYTES - 1} letters, observed length ${got.content.length} encoding ${got.encoding} truncated ${got.truncated} ending ${JSON.stringify(got.content.slice(-4))}`);
      }
      // Include an earlier non-UTF-8 pair so a cut CP949 lead byte is not
      // mistaken for an incomplete UTF-8 sequence.
      writeFileSync(cut, Buffer.concat([Buffer.from([0x8c, 0x63]), Buffer.alloc(READ_MAX_BYTES - 3, 0x61), Buffer.from([0x8c, 0x63])]));
      for (const progress of [false, true]) {
        const got = await read(cut, progress);
        if (!got.truncated || got.encoding !== 'cp949' || got.content.length !== READ_MAX_BYTES - 2 || !got.content.startsWith('똠') || !got.content.endsWith('a')) return simWorldFailure(`CP949 cut: expected complete CP949 text without the final split letter, observed length ${got.content.length} encoding ${got.encoding} truncated ${got.truncated} ending ${JSON.stringify(got.content.slice(-4))}`);
      }
      const binary = join(ctx.universeRoot, 'binary.csv'); writeFileSync(binary, Buffer.from([0, 1, 2, 3]));
      for (const progress of [false, true]) {
        let observed = 'successful read';
        try { await read(binary, progress); } catch (e) { observed = String(e); }
        if (!observed.includes('binary')) return simWorldFailure(`binary: expected refusal, observed ${observed}`);
      }
      ctx.recorder.event('korean-csv', { encodings: samples.length });
      return { ok: true };
    } catch (e) { return simWorldFailure(`expected readable Korean CSV, observed error ${String(e)}`); }
  },
}];