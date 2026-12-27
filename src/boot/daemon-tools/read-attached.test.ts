// CHAT-READS-ATTACHED-FILE — a file the person attached in this conversation can be read, and nothing else outside the chat's folder.
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { acpApprovalGatedDispatch } from '../../acp/core-turn-bridge.js';
import type { AcpTurnContext } from '../../acp/server.js';
import { writeInputSourceMeta } from '../../acp/input-source-meta.js';
import type { InputSourceRef } from '../../input/input-source-kind.js';
import { attachedFilePath, defaultAttachmentBaseDir, saveAttachmentBlob } from '../attachment-store.js';
import { dispatchRead, READ_PROGRESS_THRESHOLD_BYTES } from './read.js';
import { dispatchWrite } from './write.js';

const made: string[] = [];
afterEach(() => { for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true }); });
const folder = () => { const dir = mkdtempSync(join(tmpdir(), 'read-attached-')); made.push(dir); return dir; };
const attach = async (text: string, filename: string) => {
  const saved = await saveAttachmentBlob({ blob: new Blob([text]), filename });
  if (!saved.ok) throw new Error(saved.reason);
  made.push(dirname(saved.entry.path));
  return saved.entry.path;
};
/** One turn of a chat through the service's real door: the page sends the attached files as blocks beside the text. */
const turn = (session: string, attached: string[], source?: InputSourceRef) => {
  const signal = new AbortController().signal;
  const cwd = folder();
  const dispatch = acpApprovalGatedDispatch({
    sessionId: session, isAborted: () => false, requestApproval: async () => 'deny',
    promptBlocks: [{ type: 'text', text: 'look' }, ...attached.map((path) => ({ type: 'resource_link', name: 'file', uri: `file://${path}` }))],
    ...(source ? { promptMeta: writeInputSourceMeta(source) } : {}),
  } as unknown as AcpTurnContext, async (_name, args) => dispatchRead(args, { cwd, signal, sessionId: session }), signal);
  return (path: string) => dispatch('Read', { file_path: path }) as ReturnType<typeof dispatchRead>;
};
const quote = '품목,수량,단가\n의자,10,3000\n';

test('the chat reads the file a person attached, also in a later turn of the same conversation', async () => {
  const session = randomUUID();
  const path = await attach(quote, 'quote-rental-items.csv');
  expect((await turn(session, [path])(path)).content).toBe(quote);
  expect((await turn(session, [])(path)).content).toBe(quote);
});

test('knowing the path opens nothing: another conversation, no conversation, or a turn no person started', async () => {
  const session = randomUUID();
  const path = await attach(quote, 'quote.csv');
  const again = /attach the file again/;
  await expect(turn(session, [])(path)).rejects.toThrow(again);
  for (const kind of ['scheduled', 'llm-tool'] as const) {
    await expect(turn(session, [path], { kind } as InputSourceRef)(path)).rejects.toThrow(again);
  }
  await turn(session, [path])(path);
  await expect(turn(randomUUID(), [])(path)).rejects.toThrow(again);
  await expect(dispatchRead({ file_path: path }, { cwd: folder(), signal: new AbortController().signal })).rejects.toThrow(again);
});

test('only a plain file in the place this store gave it, even when a turn hands over its path', async () => {
  const store = defaultAttachmentBaseDir();
  const path = await attach('x', 'note.csv');
  const name = () => `att-${Date.now().toString(36)}-${randomUUID().slice(0, 4)}`;
  const secret = join(folder(), 'secret.csv');
  writeFileSync(secret, 'secret');
  const link = join(store, `${name()}-link.csv`);
  const below = join(store, `${name()}-dir`);
  const other = join(store, `other-${randomUUID()}.csv`);
  const own = join(store, name());
  const linkedFolder = join(store, name());
  made.push(link, below, other, own, linkedFolder);
  symlinkSync(secret, link);
  mkdirSync(join(own, 'deeper'), { recursive: true });
  symlinkSync(secret, join(own, 'link.csv'));
  writeFileSync(join(own, 'deeper', 'in.csv'), 'deeper');
  symlinkSync(dirname(secret), linkedFolder);
  mkdirSync(below);
  const inside = join(below, `${name()}-in.csv`);
  writeFileSync(inside, 'below');
  writeFileSync(other, 'other');
  const inputs = [link, below, other, inside, join(own, 'link.csv'), join(own, 'deeper', 'in.csv'), own, join(linkedFolder, 'secret.csv'), secret, store, `${store}/../${name()}-up.csv`, join(dirname(store), `${name()}-out.csv`)];
  const read = turn(randomUUID(), [path, ...inputs]);
  for (const input of inputs) {
    expect(attachedFilePath(input)).toBeNull();
    await expect(read(input)).rejects.toThrow(/escapes cwd/);
  }
  expect((await read(path)).content).toBe('x');
});

test('a key file stays refused when attached, and an attached file cannot be written', async () => {
  const key = await attach('not a real key', 'server.pem');
  const path = await attach('x', 'note.csv');
  await expect(turn(randomUUID(), [key])(key)).rejects.toThrow(/deny-list/);
  await expect(dispatchWrite({ file_path: path, content: 'y' }, { cwd: folder(), signal: new AbortController().signal })).rejects.toThrow(/escapes cwd/);
});

test('a big table: over the store limit it is not taken, below it the read ends and is whole', async () => {
  const row = 'chair,10,3000\n';
  const big = await saveAttachmentBlob({ blob: new Blob([row.repeat(Math.ceil(50 * 1024 * 1024 / row.length))]), filename: 'big.csv' });
  expect(big).toMatchObject({ ok: false, reason: 'too-large' });
  const text = row.repeat(Math.ceil(9 * READ_PROGRESS_THRESHOLD_BYTES / row.length));
  const path = await attach(text, 'nine.csv');
  const result = await turn(randomUUID(), [path])(path);
  expect(result.truncated).toBe(false);
  expect(result.size).toBe(text.length);
});
