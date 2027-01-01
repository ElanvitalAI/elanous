// SUBAGENT-CAPSULE-SNAPSHOT-TOOLS: what an L1 body may call on its leased snapshot (no write, no shell).
// Observation: the fleet event stream carries each call. Decision: every path resolves inside the leased root.
// Recovery: a refused call is a typed value the body can read and correct.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import isolationPolicy from '../../graphs/policies/capsule-isolation.yaml';
import type { LLMToolSpec } from '../llm/tool-spec.js';

/** Names the read-only copy to a child process that may only read: its command line gives these tools and no other. */
export const READS_ENV = 'ELANOUS_READS_COPY';
const limits = isolationPolicy.snapshot_tools;
const text = { type: 'string' as const };
const count = { type: 'integer' as const, minimum: 0 };
const spec = (name: string, description: string, properties: Record<string, unknown>, required: string[]): LLMToolSpec =>
  ({ name, description, parameters: { type: 'object', properties, required } }) as LLMToolSpec;

export const snapshotToolSpecs: readonly LLMToolSpec[] = [
  spec('Read', 'Read a file inside the immutable repository snapshot. offset and limit count lines.',
    { file_path: text, offset: count, limit: count }, ['file_path']),
  spec('ListDir', 'List one directory inside the snapshot. Directories end with a slash.', { path: text }, []),
  spec('Glob', 'List snapshot files matching a glob pattern, for example src/**/*.test.ts.', { pattern: text, path: text }, ['pattern']),
  spec('Grep', 'Search snapshot files with a regular expression. Returns path:line:text.',
    { pattern: text, path: text, glob: text, ignore_case: { type: 'boolean' } }, ['pattern']),
];

function page(lines: readonly string[], from = 0, limit = limits.max_lines, resumable = false): string {
  const size = Math.min(limits.max_lines, limit);
  const shown = lines.slice(from, from + size).join('\n');
  const rest = lines.length - from - size;
  return shown.length > limits.max_chars ? `${shown.slice(0, limits.max_chars)}\n[truncated: narrow the request]`
    : rest > 0 ? `${shown}\n[truncated: ${rest} more lines${resumable ? `, continue with offset ${from + size}` : ''}]` : shown;
}
const whole = (value: unknown): number | undefined => typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;

/** The whole tool set of a body that only answers. Any other call gets the refusal as a value it can read. */
export const copyTools = (root: string) => ({ specs: [...snapshotToolSpecs], dispatch: async (name: string, args: Record<string, unknown>): Promise<unknown> => {
  try { return runSnapshotTool(root, name, args) ?? { error: `${name} is refused: this body reads files inside its copy of the repository and does nothing else` }; }
  catch (error) { return { error: `${name} found nothing: ${String(error instanceof Error ? error.message : error).slice(0, 200)}` }; }
} });
/** Returns null when the call must be refused: unknown tool, bad argument, or a path outside the snapshot. */
export function runSnapshotTool(root: string, name: string, args: Record<string, unknown>): string | null {
  const base = realpathSync(root);
  const inside = (value: unknown): string | null => {
    if (value !== undefined && typeof value !== 'string') return null;
    const path = realpathSync(resolve(base, value ?? '.')); const rel = relative(base, path);
    return isAbsolute(rel) || rel === '..' || rel.startsWith('../') ? null : path;
  };
  if (name === 'Read') {
    const path = typeof args.file_path === 'string' ? inside(args.file_path) : null;
    return path && page(readFileSync(path, 'utf8').split('\n'), whole(args.offset), whole(args.limit), true);
  }
  const path = inside(args.path);
  if (!path) return null;
  if (name === 'ListDir') return page(readdirSync(path, { withFileTypes: true }).map(e => e.isDirectory() ? `${e.name}/` : e.name).sort());
  if ((name !== 'Glob' && name !== 'Grep') || typeof args.pattern !== 'string' || !args.pattern) return null;
  if (args.glob !== undefined && typeof args.glob !== 'string') return null;
  if ((name === 'Glob' && args.pattern.startsWith('!')) || (name === 'Grep' && typeof args.glob === 'string' && args.glob.startsWith('!'))) return null;
  // Every caller-supplied value is bound to an option or follows `--`, so it can never become a flag. rg does not follow symlinks.
  const argv = name === 'Glob' ? ['--files', '--hidden', '--sort=path', `--glob=${args.pattern}`]
    : ['--line-number', '--no-heading', '--with-filename', '--hidden', '--sort=path', `--max-columns=${limits.max_columns}`,
      ...(args.ignore_case === true ? ['--ignore-case'] : []), ...(args.glob ? [`--glob=${args.glob}`] : []), `--regexp=${args.pattern}`];
  const result = spawnSync('rg', ['--no-config', ...argv, '--', relative(base, path) || '.'],
    { cwd: base, encoding: 'utf8', timeout: limits.timeout_ms, maxBuffer: limits.max_buffer_bytes });
  if (result.error) return `search failed: ${result.error.message}`;
  if (result.status === 1) return 'no matches';
  if (result.status !== 0) return `search failed: ${result.stderr.trim().split('\n')[0]}`;
  return page(result.stdout.trimEnd().split('\n').map(line => line.replace(/^\.\//, '')));
}
