// Host-owned conversation attachment index. Never accepts a model's claim of ownership.
import { closeSync, fstatSync, lstatSync, openSync, readSync, readFileSync, writeFileSync, mkdirSync, linkSync, unlinkSync } from 'node:fs';
import { isAbsolute, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { sealBrowserApprovalReply, verifyBrowserApprovalReply, type BrowserApprovalReply } from './browser-approval-proof.js';

export interface ConversationFile { path: string; bytes: number; modified: number; device: number; inode: number; contentHash: string }
const files = new Map<string, Map<string, ConversationFile>>();

// Only the few members used here are named: the web screen reads this file, and `typeof import('../session/…')` made its type check
// read the whole host program (12-26: main had no web screen from 10:11).
interface SessionPlace { sessionRoot(): string }
interface SessionHistory {
  appendById(session: string, message: { role: 'tool'; content: string; ts: string; attachmentAuthority: HistoryFileRecord }): unknown;
  load(session: string): { messages: readonly unknown[] } | null | undefined;
}
const history = (): SessionHistory => (require('../session/session-store.js') as { defaultSessionStore: SessionHistory }).defaultSessionStore;

// This key authenticates host-created attachment records, not user/model text.
// It lives alongside the conversation store; a process with access to the OS
// account and its key remains inside the local trust boundary.
function historyKey(create: boolean): Buffer | null {
  const { sessionRoot } = require('../session/index.js') as SessionPlace;
  const root = sessionRoot();
  const path = join(root, '.attachment-authority-key');
  try {
    if (create) {
      mkdirSync(root, { recursive: true, mode: 0o700 });
      const temp = join(root, `.attachment-key-${randomUUID()}`);
      try {
        writeFileSync(temp, randomBytes(32), { mode: 0o600, flag: 'wx' });
        try { linkSync(temp, path); } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
      } finally { try { unlinkSync(temp); } catch { /* no temp remains */ } }
    }
    const key = readFileSync(path);
    return key.length === 32 ? key : null;
  } catch { return null; }
}

type HistoryFileRecord = { version: 1; session: string; file: ConversationFile; mac: string };
const historyMac = (key: Buffer, session: string, file: ConversationFile) =>
  createHmac('sha256', key).update(JSON.stringify([1, session, file.path, file.bytes, file.modified, file.device, file.inode, file.contentHash])).digest('hex');

function persistHistoryFile(session: string, file: ConversationFile): void {
  try {
    const key = historyKey(true);
    if (!key) return;
    const record: HistoryFileRecord = { version: 1, session, file, mac: historyMac(key, session, file) };
    history().appendById(session, { role: 'tool', content: '', ts: new Date().toISOString(), attachmentAuthority: record });
  } catch { /* Persistence failure never grants authority after restart. */ }
}

function historyAttachment(session: string, path: string): ConversationFile | null {
  try {
    const key = historyKey(false);
    if (!key) return null;
    const messages = history().load(session)?.messages ?? [];
    for (const message of messages) {
      const record = (message as { attachmentAuthority?: HistoryFileRecord }).attachmentAuthority;
      if (!record || record.version !== 1 || record.session !== session || record.file?.path !== path || typeof record.mac !== 'string') continue;
      const expected = Buffer.from(historyMac(key, session, record.file), 'hex');
      const actual = Buffer.from(record.mac, 'hex');
      if (actual.length === expected.length && timingSafeEqual(actual, expected) && sameFile(record.file)) return { ...record.file };
    }
  } catch { /* Corrupt or unavailable history never grants authority. */ }
  return null;
}
export function exactFile(path: string): ConversationFile | null {
  if (!isAbsolute(path) || path.split(/[\\/]/).some(p => p === '.' || p === '..')) return null;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    for (let parent = dirname(path); parent !== dirname(parent); parent = dirname(parent)) {
      // macOS provides /tmp and /var as system aliases; user-created directory links grant nothing.
      if (lstatSync(parent).isSymbolicLink() && !['/tmp', '/var'].includes(parent)) return null;
    }
    const fd = openSync(path, 'r');
    try {
      const matches = (s: typeof stat) => s.isFile() && s.dev === stat.dev && s.ino === stat.ino && s.size === stat.size && s.mtimeMs === stat.mtimeMs && s.ctimeMs === stat.ctimeMs;
      if (!matches(fstatSync(fd))) return null;
      const hash = createHash('sha256');
      const buffer = Buffer.allocUnsafe(64 * 1024);
      let remaining = stat.size;
      while (remaining > 0) {
        const count = readSync(fd, buffer, 0, Math.min(buffer.length, remaining), null);
        if (count === 0) return null;
        hash.update(buffer.subarray(0, count));
        remaining -= count;
      }
      if (!matches(fstatSync(fd))) return null;
      return { path, bytes: stat.size, modified: stat.mtimeMs, device: stat.dev, inode: stat.ino, contentHash: hash.digest('hex') };
    } finally { closeSync(fd); }
  } catch { return null; }
}
export function sameFile(file: ConversationFile): boolean {
  const now = exactFile(file.path);
  return !!now && now.path === file.path && now.bytes === file.bytes && now.modified === file.modified && now.device === file.device && now.inode === file.inode && now.contentHash === file.contentHash;
}
export function rememberConversationAttachments(session: string, blocks: readonly { type: string; uri?: string | null }[]): void {
  const owned = files.get(session) ?? new Map<string, ConversationFile>();
  for (const block of blocks) {
    if (!['image', 'resource_link'].includes(block.type) || !block.uri?.startsWith('file:')) continue;
    try {
      const file = exactFile(fileURLToPath(block.uri));
      if (file) {
        owned.set(file.path, file);
        persistHistoryFile(session, file);
      }
    } catch { /* A remote resource does not grant local disk access. */ }
  }
  files.set(session, owned);
}
/** What this conversation was given since the service started, each file still as it was then. */
export const conversationFiles = (session: string): string[] => [...(files.get(session)?.values() ?? [])].filter(sameFile).map((file) => file.path);
export function conversationAttachment(session: string, path: string): ConversationFile | null {
  const file = files.get(session)?.get(path);
  return file && sameFile(file) ? { ...file } : historyAttachment(session, path);
}
export interface FileAuthority { file: ConversationFile; session: string; binding: BrowserApprovalReply; proof: string }
const digest = (file: ConversationFile, session: string) => createHash('sha256').update(JSON.stringify([session, file.path, file.bytes, file.modified, file.device, file.inode, file.contentHash])).digest('hex');
export function sealFileAuthority(session: string, path: string, ttlMs: number): FileAuthority | null {
  const file = conversationAttachment(session, path);
  if (!file) return null;
  const binding = { ticket: randomUUID(), digest: digest(file, session), decision: 'conversation-file', expiresAt: new Date(Date.now() + ttlMs).toISOString() };
  return { file, session, binding, proof: sealBrowserApprovalReply(binding) };
}
export function verifyFileAuthority(key: string, authority: FileAuthority, path: string): ConversationFile | null {
  try {
    if (authority.file.path !== path || authority.binding.decision !== 'conversation-file' || Date.parse(authority.binding.expiresAt) <= Date.now()
      || authority.binding.digest !== digest(authority.file, authority.session) || !sameFile(authority.file)
      || !verifyBrowserApprovalReply(key, authority.binding, authority.proof)) return null;
    return { ...authority.file };
  } catch { return null; }
}
