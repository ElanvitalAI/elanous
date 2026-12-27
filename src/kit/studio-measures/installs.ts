import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

interface InstallEvent { studio: string; at: string; success: boolean }
export interface InstallSummary { studio: string; attempts: number; successes: number; successRate: number }
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const file = (root: string) => join(root, 'studio-measures', 'installs.jsonl');

/** Only the declared studio identifier and the outcome leave the installer, and only to this local file. */
export function recordStudioInstall(root: string, studio: string, success: boolean): void {
  if (!ID.test(studio) || typeof success !== 'boolean') throw new Error('Invalid studio install measurement');
  mkdirSync(join(root, 'studio-measures'), { recursive: true, mode: 0o700 });
  appendFileSync(file(root), JSON.stringify({ studio, at: new Date().toISOString(), success }) + '\n', { mode: 0o600 });
}

/** Reject damaged records instead of silently reporting a misleading success rate. */
export function studioInstallSummary(root: string, now = Date.now()): InstallSummary[] {
  let text: string;
  try { text = readFileSync(file(root), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const counts = new Map<string, { attempts: number; successes: number }>();
  const lines = text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  for (const line of lines) {
    let value: unknown;
    try { value = JSON.parse(line); } catch { throw new Error('Invalid studio install measurement'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid studio install measurement');
    const row = value as InstallEvent;
    if (Object.keys(row).sort().join(',') !== 'at,studio,success' || typeof row.studio !== 'string' || !ID.test(row.studio) || typeof row.success !== 'boolean' || typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at)) || new Date(row.at).toISOString() !== row.at) throw new Error('Invalid studio install measurement');
    const time = Date.parse(row.at);
    if (time < now - 7 * 24 * 60 * 60 * 1000 || time > now) continue;
    const count = counts.get(row.studio) ?? { attempts: 0, successes: 0 };
    count.attempts++;
    if (row.success) count.successes++;
    counts.set(row.studio, count);
  }
  return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([studio, count]) => ({ studio, ...count, successRate: count.successes / count.attempts }));
}
