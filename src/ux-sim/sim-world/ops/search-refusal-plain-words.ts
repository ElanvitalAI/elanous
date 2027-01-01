// Drive the customer Grep door in a fresh process with an isolated home and policy cache.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

if (import.meta.main) {
  const { dispatchGrep } = await import('../../../skills/tools/grep.js');
  try {
    await dispatchGrep({ pattern: 'needle', path: process.env.HOME });
    console.error('wide search was not refused');
    process.exitCode = 1;
  } catch (error) {
    const actual = error instanceof Error ? error.message : String(error);
    if (actual !== 'This folder is too broad to search. Please choose a smaller folder.') {
      console.error(`customer refusal mismatch: ${actual}`);
      process.exitCode = 1;
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SEARCH-REFUSAL-PLAIN-WORDS',
  title: 'A broad search asks for a smaller folder',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'customer-search-'));
    try {
      const home = join(root, 'home');
      mkdirSync(home);
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
      delete env.ELANOUS_HOST_ROLE;
      const child = spawnSync(process.execPath, [import.meta.path], { env, encoding: 'utf8' });
      if (child.status !== 0) return simWorldFailure(child.error?.message || child.stderr.trim() || 'customer search worker failed');
      ctx.recorder.event('customer-search-refused', { result: 'plain words' });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
