// CLASS-CODE-USER-LINES-KEPT: whatever goes wrong while a class code is set up or undone, a line the student wrote is still in
// config.toml or .env afterwards. Real part: applyClassLlm and undoClassLlm on real files. Faults: a damaged marker, an edit
// between two codes, a folder that refuses the restore record. 🔗 내부 문서 `COMPUTE-GRANT` §9c
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyClassLlm, codexClassStatePath, codexConfigPath, codexEnvPath, undoClassLlm } from '../../../kit/compute-grant/codex-setup.js';
import type { SimWorldScenario } from '../types.js';

const START = /^# managed by elanous — class code credit.*\n/m;
const END = '# end elanous class code section\n';
const ENV_START = /^# managed by elanous — class code key.*\n/m;
const ENV_END = '# end elanous class code key\n';
const MINE = 'approval_policy = "never"\n';
const TABLE = '[mcp_servers.mine]\ncommand = "my-server"\n';
const LEFTOVER = 'model = "their-model" # elanous class code\n';

interface Case {
  config?: string; env?: string;
  /** Lines the student wrote. Each must still be live in the file at the end. */
  keep?: { config?: string[]; env?: string[] };
  run(w: World): Promise<void>;
  /** The class setup is gone at the end (default) · or the undo must have refused and kept its record. */
  end?: 'clean' | 'refused';
}
interface World {
  config: string; env: string; state: string; mark: string;
  read(path: string): string;
  edit(path: string, change: (text: string) => string): void;
  code(owner: string): Promise<void>;
  undo(owner: string): Promise<{ envCleared: boolean; code?: string }>;
}
const insist = (ok: boolean, why: string) => { if (!ok) throw new Error(why); };

export const classLineCases: Record<string, Case> = {
  'restore record cannot be written, then undo again': {
    config: LEFTOVER + MINE, keep: { config: [LEFTOVER, MINE] },
    async run(w) {
      await w.code('a');
      mkdirSync(w.mark); writeFileSync(join(w.mark, 'busy'), '');
      await w.undo('a').then(() => insist(false, 'undo hid the failed record'), () => {});
      rmSync(w.mark, { recursive: true });
      await w.undo('a');
    },
  },
  'key cleanup fails, a second code is set up, then undo': {
    config: MINE, keep: { config: [MINE] },
    async run(w) {
      await w.code('a');
      const env = w.read(w.env);
      w.edit(w.env, t => t.replace(ENV_END, ''));
      insist((await w.undo('a')).code === 'env-cleanup-failed', 'a damaged end marker was reported as cleaned');
      writeFileSync(w.env, env);
      await w.code('b');
      await w.undo('b');
    },
  },
  'start marker of the key is gone': {
    config: MINE, env: 'MY_TOKEN=1\n', keep: { config: [MINE], env: ['MY_TOKEN=1\n'] }, end: 'refused',
    async run(w) { await w.code('a'); w.edit(w.env, t => t.replace(ENV_START, '')); await w.undo('a'); },
  },
  'both markers of the key are gone': {
    end: 'refused',
    async run(w) { await w.code('a'); w.edit(w.env, t => t.replace(ENV_START, '').replace(ENV_END, '')); await w.undo('a'); },
  },
  'settings added between two codes': {
    config: MINE, env: 'MY_TOKEN=1\n', keep: { config: [MINE, TABLE], env: ['MY_TOKEN=1\n', 'LATER=2\n'] },
    async run(w) { await w.code('a'); w.edit(w.config, t => t + TABLE); w.edit(w.env, t => t + 'LATER=2\n'); await w.code('b'); await w.undo('b'); },
  },
  'settings added between two codes, files absent at first': {
    keep: { config: [TABLE], env: ['LATER=2\n'] },
    async run(w) { await w.code('a'); w.edit(w.config, t => t + TABLE); w.edit(w.env, t => t + 'LATER=2\n'); await w.code('b'); await w.undo('b'); },
  },
  'settings written inside our sections': {
    config: MINE, keep: { config: [MINE, TABLE], env: ['INSIDE=3\n'] },
    async run(w) { await w.code('a'); w.edit(w.config, t => t.replace(END, TABLE + END)); w.edit(w.env, t => t.replace(ENV_END, 'INSIDE=3\n' + ENV_END)); await w.undo('a'); },
  },
  'settings written inside our sections, then a second code': {
    config: MINE, keep: { config: [MINE, TABLE], env: ['INSIDE=3\n'] },
    async run(w) { await w.code('a'); w.edit(w.config, t => t.replace(END, TABLE + END)); w.edit(w.env, t => t.replace(ENV_END, 'INSIDE=3\n' + ENV_END)); await w.code('b'); await w.undo('b'); },
  },
  'end marker of the settings is gone, then a second code': {
    config: MINE, keep: { config: [MINE, TABLE] },
    async run(w) { await w.code('a'); w.edit(w.config, t => t.replace(END, '') + TABLE); await w.code('b'); await w.undo('b'); },
  },
  'an older tagged line and an edit after setup': {
    config: LEFTOVER + MINE, keep: { config: [LEFTOVER, MINE, TABLE] },
    async run(w) { await w.code('a'); w.edit(w.config, t => t + TABLE); await w.undo('a'); },
  },
  'the student picked another model after setup': {
    config: 'model = "first"\n' + MINE, keep: { config: ['model = "chosen"\n', MINE] },
    async run(w) { await w.code('a'); w.edit(w.config, t => t.replace(/^model = .*$/m, 'model = "chosen"')); await w.undo('a'); },
  },
};

/** Run one case on real files. Null = every line kept. */
export async function runClassLineCase(c: Case): Promise<string | null> {
  const home = mkdtempSync(join(tmpdir(), 'class-lines-'));
  try {
    mkdirSync(join(home, '.codex'));
    const deps = { home, platform: process.platform };
    const w: World = {
      config: codexConfigPath(home), env: codexEnvPath(home), state: codexClassStatePath(home), mark: `${codexClassStatePath(home)}.config-restored`,
      read: p => (existsSync(p) ? readFileSync(p, 'utf8') : ''),
      edit(p, change) { const before = this.read(p); const next = change(before); insist(next !== before, 'the edit changed nothing'); writeFileSync(p, next); },
      async code(owner) {
        const r = await applyClassLlm({ provider: 'fixture', providerId: 'class', envKey: 'CLASS_TEST', profile: 'class', model: `class-${owner}`, apiBase: 'https://relay.example/v1', wireApi: 'responses', key: randomUUID() }, deps, owner);
        insist(r.ok, `setup ${owner}: ${r.detail}`);
      },
      undo: owner => undoClassLlm('CLASS_TEST', deps, owner),
    };
    if (c.config !== undefined) writeFileSync(w.config, c.config);
    if (c.env !== undefined) writeFileSync(w.env, c.env);
    await c.run(w);
    const config = w.read(w.config), env = w.read(w.env);
    const lost = [...(c.keep?.config ?? []).filter(l => !`\n${config}`.includes(`\n${l}`)), ...(c.keep?.env ?? []).filter(l => !`\n${env}`.includes(`\n${l}`))];
    if (lost.length) return `lost ${JSON.stringify(lost)}`;
    Bun.TOML.parse(config);
    if (START.test(config) || config.includes('model_providers.class') || config.includes('"class-')) return 'the class settings are still in config.toml';
    if (c.end === 'refused') return env.includes('CLASS_TEST') && existsSync(w.state) ? null : 'a key that is still there was reported as cleaned';
    if (env.includes('CLASS_TEST')) return 'the class key is still in .env';
    return existsSync(w.state) ? 'the setup record is still there' : null;
  } catch (e) { return String((e as Error).message); } finally { rmSync(home, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-CODE-USER-LINES-KEPT',
  title: 'No failure while a class code is set up or undone deletes a line the student wrote',
  async run(ctx) {
    const bad: string[] = [];
    for (const [name, c] of Object.entries(classLineCases)) {
      const why = await runClassLineCase(c);
      ctx.recorder.event('class-code.user-lines', { name, ok: why === null, why });
      if (why) bad.push(`${name}: ${why}`);
    }
    return bad.length ? { ok: false as const, diff: bad.join('\n') } : { ok: true as const };
  },
}];
