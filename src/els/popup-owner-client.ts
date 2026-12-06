// The authenticated owner surfaces forward a single popup action over the same pane socket.
import { spawnSync } from 'node:child_process';
import { basename } from 'node:path';
import { humanOwnerToken } from './human-terminal-auth.js';
import { requestEls } from './client.js';
import type { ElsResult } from './core.js';
import type { PopupTerminalRequest } from './popup-terminal.js';

export function popupOwnerRequest(socket: string, request: PopupTerminalRequest): Promise<ElsResult> {
  const credential = process.env.ELANOUS_ELS_OWNER_TOKEN
    || humanOwnerToken({ env: process.env, socketPath: socket, isTerminal: true });
  if (!credential) return Promise.resolve({ exitCode: 1, message: 'Terminal owner access is unavailable.' });
  return requestEls(socket, request, undefined, credential);
}

export function popupBrowserInput(value: unknown): Extract<PopupTerminalRequest, { action: 'take' | 'type' }> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (typeof row.pane !== 'string' || typeof row.controller !== 'string' || !/^[a-f\d-]{36}$/i.test(row.controller))
    return undefined;
  const base = { op: 'popup-terminal' as const, pane: row.pane, controller: `Mobile:${row.controller}` };
  if (row.action === 'take') return { ...base, action: 'take' };
  if (row.action === 'type' && typeof row.text === 'string' && typeof row.enter === 'boolean')
    return { ...base, action: 'type', text: row.text, enter: row.enter };
  return undefined;
}

// The bridge uses the registered operator SSH login. An env variable alone cannot claim this transport.
export function isPopupOwnerSshSession(): boolean {
  if (!process.env.SSH_CONNECTION) return false;
  const ps = spawnSync('ps', ['-Ao', 'pid=,ppid=,uid=,comm='], { encoding: 'utf8' });
  if (ps.status !== 0) return false;
  const rows = new Map(ps.stdout.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    return match ? [[Number(match[1]), { parent: Number(match[2]), uid: Number(match[3]), command: basename(match[4]!) }]] as const : [];
  }));
  for (let pid = process.ppid; pid > 1;) {
    const row = rows.get(pid);
    if (!row || row.parent === pid) return false;
    if (row.uid === 0 && (row.command === 'sshd' || row.command === 'sshd-session')) return true;
    pid = row.parent;
  }
  return false;
}
