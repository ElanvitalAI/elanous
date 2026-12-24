import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';

/** The TUI passes its selection to its REPL child; native CLI sessions use their own indexed rollout. */
export function localHandModel(env: NodeJS.ProcessEnv = process.env): string | null {
  const provider = env.ELANOUS_LLM_PROVIDER?.trim();
  const model = env.ELANOUS_LLM_MODEL?.trim();
  if (provider && model) return `${provider}/${model}`;
  const thread = env.CODEX_THREAD_ID?.trim();
  if (!thread) return null;
  return indexedSessionModel(env.CODEX_HOME?.trim() || join(homedir(), '.codex'), thread);
}

function indexedSessionModel(home: string, thread: string): string | null {
  try {
    const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
    const indexes = readdirSync(home).filter(name => /^state_\d+\.sqlite$/u.test(name))
      .sort((a, b) => Number(b.match(/\d+/u)?.[0]) - Number(a.match(/\d+/u)?.[0]));
    for (const name of indexes) {
      let db: InstanceType<typeof Database> | undefined;
      try {
        db = new Database(join(home, name), { readonly: true, strict: true });
        const row = db.query('SELECT rollout_path FROM threads WHERE id = ?').get(thread) as { rollout_path?: unknown } | null;
        if (typeof row?.rollout_path !== 'string') continue;
        const root = realpathSync(join(home, 'sessions'));
        const file = realpathSync(row.rollout_path);
        const rel = relative(root, file);
        if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue;
        const turns = readFileSync(file, 'utf8').split('\n').filter(line => line.includes('"turn_context"')).flatMap(line => {
          try { const r = JSON.parse(line) as { type?: string; payload?: { model?: unknown } }; return r.type === 'turn_context' && typeof r.payload?.model === 'string' ? [r.payload.model] : []; }
          catch { return []; }
        });
        return turns.at(-1) ?? null;
      } catch { /* another index may have this thread */ }
      finally { db?.close(); }
    }
  } catch { /* an unreadable index leaves the model unknown */ }
  return null;
}
