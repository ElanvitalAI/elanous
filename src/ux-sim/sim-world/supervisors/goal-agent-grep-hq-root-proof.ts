import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

// Each worker gets an isolated HOME, policy cache and log sink.
async function exercise() {
  const { dispatchGrep: daemon } = await import('../../../boot/daemon-tools/grep.js');
  const { dispatchGrep: grep } = await import('../../../skills/tools/grep.js');
  const { dispatchGlob: glob } = await import('../../../skills/tools/glob.js');
  const { debug } = await import('../../../debug/log.js');
  const home = homedir();
  if (home !== process.argv[2]) throw new Error('Expected the synthetic home');
  const hq = join(home, 'elanous-hq');
  const repo = join(hq, 'repo.git');
  const src = join(repo, 'src');
  const pattern = 'scene_marker';
  const ctx = { cwd: hq, signal: new AbortController().signal };
  const rows: unknown[] = [];
  debug.registerSink({ name: 'search-proof', emit(row) {
    if (row.category === 'tools.search' && row.event === 'search-root-refused') rows.push(row.data);
  } });
  async function refused(label: string, call: () => Promise<unknown>) {
    const before = rows.length;
    try { await call(); }
    catch (error) {
      if (!String(error).includes('search root too wide: narrow to a subdirectory (see seat-state/INDEX.md)')) throw error;
      if (rows.length !== before + 1) throw new Error(label + ': expected one refusal row');
      return;
    }
    throw new Error(label + ': search ran');
  }
  await refused('daemon default', () => daemon({ pattern }, ctx));
  for (const path of [home, hq, repo, dirname(home), join(home, 'alias')]) {
    await refused('grep ' + path, () => grep({ pattern, path }));
    await refused('glob ' + path, () => glob({ pattern: '*.ts', path }));
  }
  const hit = await daemon({ pattern, path: 'repo.git/src' }, ctx);
  const content = await grep({ pattern, path: src, output_mode: 'content' });
  const files = await glob({ pattern: '*.ts', path: src });
  if (hit.matches.length !== 1 || !content.output.includes(pattern) || !files.output.includes('scene.ts')) {
    throw new Error('Narrow search did not return the fixture');
  }
  console.log(JSON.stringify({ refused: rows.length, narrow: 3 }));
}

if (import.meta.main) {
  try { await exercise(); }
  catch (error) {
    console.error(String(error));
    process.exitCode = 1;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-AGENT-GREP-HQ-ROOT-PROOF',
  title: 'Agent searches refuse broad roots and still find a scene after restart',
  async run(ctx) {
    const base = mkdtempSync(join(ctx.universeRoot, 'search-'));
    try {
      const home = join(base, 'home');
      const hq = join(home, 'elanous-hq');
      const src = join(hq, 'repo.git', 'src');
      mkdirSync(src, { recursive: true });
      symlinkSync(hq, join(home, 'alias'), 'dir');
      writeFileSync(join(src, 'scene.ts'), 'scene_marker\n');
      for (const phase of ['initial', 'restart']) {
        const child = spawnSync(process.execPath, [import.meta.path, home], {
          env: { ...process.env, HOME: home },
          encoding: 'utf8', timeout: 15000,
        });
        if (child.status !== 0) return { ok: false, diff: child.error?.message || child.stderr.trim().split('\n').at(-1) || 'Search worker failed' };
        ctx.recorder.event('agent-search', { phase, ...JSON.parse(child.stdout.trim()) });
      }
      return { ok: true };
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  },
}];
