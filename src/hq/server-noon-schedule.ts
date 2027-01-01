import { spawnElanousSync } from '../instance/spawn-elanous.js';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const SERVER_NOON_CRON = '0 12 * * *';
type Runner = (args: string[]) => { status: number | null; stdout: string; stderr: string };

/** Install only after deploying the same checkout on the target host. */
export function installServerNoonSchedule(options: { host: string; expectedHost: string; home: string; bun: string; run: Runner }): 'installed' | 'already-installed' {
  if (!options.expectedHost || options.host !== options.expectedHost) throw new Error('server noon schedule refused: wrong host');
  if (![options.home, options.bun].every(s => /^\/[A-Za-z0-9_./@-]+$/.test(s))) throw new Error('unsafe home or bun path');
  const script = join(options.home, 'source', 'elanous-agent', 'scripts', 'server-noon-tidy.ts');
  const command = `nice -n 10 ${options.bun} ${script}`;
  const lock = join(options.home, '.elanous', 'server-noon-schedule.lock');
  mkdirSync(dirname(lock), { recursive: true });
  try { mkdirSync(lock); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('server noon schedule installer lock exists; inspect before removing');
    throw error;
  }
  try {
    writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, host: options.host }) + '\n', { flag: 'wx', mode: 0o600 });
    const invoke = (args: string[]): Record<string, unknown> => {
      const r = options.run(args);
      if (r.status !== 0) throw new Error(`schedule command failed: ${r.stderr}`);
      let value: unknown;
      try { value = JSON.parse(r.stdout); } catch { throw new Error('schedule command returned invalid JSON'); }
      if (!value || typeof value !== 'object' || Array.isArray(value) || 'error' in value) throw new Error('schedule command returned an error');
      return value as Record<string, unknown>;
    };
    const listed = invoke(['list', '--json']);
    if (!Array.isArray(listed.schedules)) throw new Error('schedule list omitted schedules');
    const matches = listed.schedules.filter((item: unknown) => item && typeof item === 'object' && [Reflect.get(item, 'command'), Reflect.get(item, 'command_full')].some(v => typeof v === 'string' && v.includes('server-noon-tidy.ts')));
    if (matches.length) {
      const row = matches[0];
      const full = Reflect.get(row, 'command_full') ?? Reflect.get(row, 'command');
      if (matches.length === 1 && Reflect.get(row, 'enabled') === true && Reflect.get(row, 'cron') === SERVER_NOON_CRON && typeof full === 'string' && (full === command || full.startsWith(command + ' >> '))) return 'already-installed';
      throw new Error('conflicting server noon schedule exists; inspect it before installing');
    }
    const created = invoke(['create', '--cron', SERVER_NOON_CRON, '--command', command, '--json']);
    if (typeof created.created !== 'string') throw new Error('schedule creation did not confirm the new entry');
    return 'installed';
  } finally { rmSync(lock, { recursive: true, force: true }); }
}

export function liveScheduleRunner(checkout: string): Runner {
  return args => {
    const r = spawnElanousSync(['schedule', ...args], { bin: join(checkout, 'bin', 'elanous.mjs'), encoding: 'utf8', timeout: 30_000 });
    return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr || r.error?.message || '') };
  };
}
