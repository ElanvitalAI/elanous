// Host-owned conversation attachment index. Never accepts a model's claim of ownership.
import { lstatSync } from 'node:fs';
import { isAbsolute, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { sealBrowserApprovalReply, verifyBrowserApprovalReply, type BrowserApprovalReply } from './browser-approval-proof.js';

export interface ConversationFile { path: string; bytes: number; modified: number; device: number; inode: number }
const files = new Map<string, Map<string, ConversationFile>>();
export function exactFile(path: string): ConversationFile | null {
  if (!isAbsolute(path) || path.split(/[\\/]/).some(p => p === '.' || p === '..')) return null;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    for (let parent = dirname(path); parent !== dirname(parent); parent = dirname(parent)) {
      // macOS provides /tmp and /var as system aliases; user-created directory links grant nothing.
      if (lstatSync(parent).isSymbolicLink() && !['/tmp', '/var'].includes(parent)) return null;
    }
    return { path, bytes: stat.size, modified: stat.mtimeMs, device: stat.dev, inode: stat.ino };
  } catch { return null; }
}
export function sameFile(file: ConversationFile): boolean {
  const now = exactFile(file.path);
  return !!now && now.path === file.path && now.bytes === file.bytes && now.modified === file.modified && now.device === file.device && now.inode === file.inode;
}
export function rememberConversationAttachments(session: string, blocks: readonly { type: string; uri?: string | null }[]): void {
  const owned = files.get(session) ?? new Map<string, ConversationFile>();
  for (const block of blocks) {
    if (!['image', 'resource_link'].includes(block.type) || !block.uri?.startsWith('file:')) continue;
    try {
      const file = exactFile(fileURLToPath(block.uri));
      if (file) owned.set(file.path, file);
    } catch { /* A remote resource does not grant local disk access. */ }
  }
  files.set(session, owned);
}
export function conversationAttachment(session: string, path: string): ConversationFile | null {
  const file = files.get(session)?.get(path);
  return file && sameFile(file) ? { ...file } : null;
}
export interface FileAuthority { file: ConversationFile; session: string; binding: BrowserApprovalReply; proof: string }
const digest = (file: ConversationFile, session: string) => createHash('sha256').update(JSON.stringify([session, file.path, file.bytes, file.modified, file.device, file.inode])).digest('hex');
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
