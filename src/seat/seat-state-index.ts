import { lstatSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const START = '<!-- seat-state-index:start -->';
const END = '<!-- seat-state-index:end -->';
const folders = ['evidence', 'plans', 'tools'] as const;

/** Generate only a bounded, deterministic directory index; never follow links or touch seat files. */
export function renderSeatStateIndex(root: string): string {
  const entries = readdirSync(root, { withFileTypes: true })
    .filter(e => e.isDirectory() && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const lines = [START, '## Seat-state layout (generated)', '', '| Seat | HANDOFF | evidence | plans | tools |', '|---|---|---|---|---|'];
  for (const e of entries) {
    const base = join(root, e.name);
    const link = (name: string, directory: boolean): string => {
      try {
        const stat = lstatSync(join(base, name));
        if (!(directory ? stat.isDirectory() : stat.isFile())) return '—';
        return `[${name}](${encodeURIComponent(e.name)}/${name}${directory ? '/' : ''})`;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '—';
        throw error;
      }
    };
    lines.push(`| ${e.name} | ${link('HANDOFF.md', false)} | ${folders.map(f => link(f, true)).join(' | ')} |`);
  }
  return [...lines, END].join('\n');
}

/** Replace only our marked section. Existing manually maintained content remains intact. */
export function refreshSeatStateIndex(root: string): boolean {
  const path = join(root, 'INDEX.md');
  let old: string;
  let mode = 0o600;
  try {
    const existing = lstatSync(path);
    if (!existing.isFile()) throw new Error('INDEX.md must be a regular file');
    mode = existing.mode & 0o777;
    old = readFileSync(path, 'utf8');
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    old = '# HQ seat-state index\n';
  }
  const start = old.indexOf(START), end = old.indexOf(END);
  if ((start < 0) !== (end < 0) || (start >= 0 && (end < start || old.indexOf(START, start + 1) >= 0 || old.indexOf(END, end + 1) >= 0))) {
    throw new Error('Invalid or duplicate seat-state index markers; refusing to overwrite');
  }
  const section = renderSeatStateIndex(root);
  const next = start < 0 ? `${old}${old.endsWith('\n') ? '' : '\n'}\n${section}\n` : old.slice(0, start) + section + old.slice(end + END.length);
  if (old === next) return false;
  const temp = join(root, `.INDEX.${randomUUID()}.tmp`);
  try { writeFileSync(temp, next, { flag: 'wx', mode }); renameSync(temp, path); }
  finally { try { unlinkSync(temp); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; } }
  return true;
}

if (import.meta.main) {
  const [root, mode = '--once'] = process.argv.slice(2);
  if (!root || !['--once', '--watch'].includes(mode) || process.argv.length > 4) {
    console.error('Usage: bun src/seat/seat-state-index.ts <seat-state-root> [--once|--watch]');
    process.exit(2);
  }
  const refresh = () => { try { const changed = refreshSeatStateIndex(root); console.log(`seat-state index refresh at=${new Date().toISOString()} changed=${changed}`); } catch (e) { console.error('seat-state index refresh failed:', e); if (mode === '--once') process.exitCode = 1; } };
  refresh();
  if (mode === '--watch') setInterval(refresh, 60_000);
}
