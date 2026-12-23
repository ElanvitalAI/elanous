import { posix, win32 } from 'node:path';
import { sameWindow, type ApprovedWindow } from './approved-window.js';
export interface RunScope { runId: string; sites: readonly string[]; windows: readonly ApprovedWindow[]; files: readonly string[]; expiresAt: number }
export type ScopeAction = { kind: 'site'; url: string } | { kind: 'window'; window: ApprovedWindow } | { kind: 'file'; path: string } | { kind: 'money' | 'delete' | 'send' | 'account' };

type Decision = { ok: true } | { ok: false; why: string };
const no = (why: string): Decision => ({ ok: false, why });
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const windowValid = (v: ApprovedWindow) => v !== null && typeof v === 'object' && text(v.hwnd) && Number.isSafeInteger(v.pid) && v.pid > 0 && text(v.startedAt) && text(v.title) && v.title.trim().length > 0;
export const siteOrigin = (s: string): string | null => {
  try {
    const u = new URL(s);
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password ? u.origin : null;
  } catch { return null; }
};
const absolute = (s: unknown): s is string => typeof s === 'string' && !s.includes('\0') && (
  (posix.isAbsolute(s) && posix.normalize(s) === s && !s.startsWith('//')) ||
  (win32.isAbsolute(s) && win32.normalize(s) === s && !s.startsWith('\\\\'))
);
const valid = (s: RunScope): boolean => text(s.runId) && Number.isFinite(s.expiresAt) &&
  Array.isArray(s.sites) && s.sites.every(v => text(v) && siteOrigin(v) === v) &&
  Array.isArray(s.windows) && s.windows.every(windowValid) &&
  Array.isArray(s.files) && s.files.every(absolute);

/** This check only narrows existing authorization. A caller must still perform all its normal checks. */
export function insideScope(scope: RunScope | null, runId: string, action: unknown, now: number): Decision {
  try {
    if (!scope || !valid(scope)) return no('The run scope could not be read.');
    if (!text(runId) || scope.runId !== runId) return no('This approval belongs to a different run.');
    if (!Number.isFinite(now) || now >= scope.expiresAt) return no('This approval has expired.');
    if (!action || typeof action !== 'object') return no('This action is not understood.');
    const a = action as Record<string, unknown>;
    switch (a.kind) {
      case 'site': {
        const site = typeof a.url === 'string' ? siteOrigin(a.url) : null;
        return site && scope.sites.includes(site) ? { ok: true } : no('This site is outside the approved scope.');
      }
      case 'window': {
        const w = a.window as ApprovedWindow;
        return windowValid(w) && scope.windows.some(v => sameWindow(v, w))
          ? { ok: true } : no('This window is outside the approved scope.');
      }
      case 'file': return absolute(a.path) && scope.files.includes(a.path) ? { ok: true } : no('This file is outside the approved scope.');
      case 'money': case 'delete': case 'send': case 'account': return no('This action needs a new approval.');
      default: return no('This action is not understood.');
    }
  } catch { return no('The run scope could not be read.'); }
}

const scopes = new Map<string, RunScope>();
const stoppedRuns = new Set<string>();
export function stoppedScope(runId: string): boolean { return stoppedRuns.has(runId); }
export function stopScope(runId: string): void {
  if (scopes.has(runId)) stoppedRuns.add(runId);
  closeScope(runId);
}
export function openScope(scope: RunScope): void {
  if (!scope || !valid(scope)) throw new Error('The run scope could not be read.');
  const snapshot: RunScope = Object.freeze({ runId: scope.runId, expiresAt: scope.expiresAt,
    sites: Object.freeze([...scope.sites]), files: Object.freeze([...scope.files]),
    windows: Object.freeze(scope.windows.map(w => Object.freeze({ hwnd: w.hwnd, pid: w.pid, startedAt: w.startedAt, title: w.title }))) });
  stoppedRuns.delete(snapshot.runId);
  scopes.set(snapshot.runId, snapshot);
}
export function closeScope(runId: string): void { scopes.delete(runId); }
export function scopeOf(runId: string): RunScope | null { return scopes.get(runId) ?? null; }
