// A run starts in memory. On first child handoff, publish the already spent
// calls and deadline once. Siblings claim the remaining slots with O_EXCL.
import { mkdtempSync, readFileSync, realpathSync, writeFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { prodInstanceRoot, resolveInstance, sameInstanceRoot } from '../instance/resolve.js';
import type { SimLlmBudget } from './fake-llm.js';

interface PublishedRun extends SimLlmBudget {
  spent: number;
  deadline: number;
  cassette: string;
}

function isolatedRoot(file: string) {
  const root = realpathSync(dirname(file));
  if (sameInstanceRoot(root, prodInstanceRoot()) || resolveInstance({ explicitFlagRoot: root }).kind !== 'test')
    throw new Error('Simulation LLM child requires an isolated test root');
  return root;
}

export function llmRun(file: string | undefined, budget: SimLlmBudget | undefined, now: () => number,
  env: NodeJS.ProcessEnv = process.env) {
  const start = now();
  let local = 0;
  let dir: string | undefined;
  let published: PublishedRun | undefined;
  const inherited = env.ELANOUS_SIM_LLM_RUN;
  if (inherited !== undefined) {
    if (!file || !/^llm-run-[\w-]+$/.test(inherited)) throw new Error('Invalid inherited LLM run');
    const root = isolatedRoot(file);
    dir = join(root, inherited);
    if (root !== env.ELANOUS_STATE_DIR || root !== env.ELANOUS_CONFIG_DIR || root !== env.HOME || realpathSync(dir) !== dir)
      throw new Error('Simulation LLM child universe mismatch');
    const row: PublishedRun = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
    if (row.cassette !== basename(file) || !Number.isSafeInteger(row.spent) || row.spent < 0
      || !Number.isFinite(row.deadline) || !Number.isSafeInteger(row.maxCalls) || row.maxCalls <= 0
      || !Number.isFinite(row.maxWallMs) || row.maxWallMs <= 0)
      throw new Error('Invalid inherited LLM budget');
    published = row;
    budget = row;
  }

  const calls = () => dir && published
    ? published.spent + readdirSync(dir).filter(name => name.startsWith('call-')).length : local;
  const elapsed = () => Math.max(0, now() - start, published ? published.maxWallMs - (published.deadline - Date.now()) : 0);
  function claim() {
    if (!dir || !published) { local++; return; }
    for (let n = calls(); n < published.maxCalls; n++) {
      try { writeFileSync(join(dir, 'call-' + n), '', { flag: 'wx', mode: 0o600 }); return; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    throw new Error('simulation real LLM call budget exceeded');
  }

  function childEnvironment(): Record<string, string> {
    if (!file || !budget) throw new Error('Simulation LLM child needs a world cassette and budget');
    const root = isolatedRoot(resolve(file));
    const { childInstanceScope } = require('../instance/child-scope.js') as typeof import('../instance/child-scope.js');
    const scope = childInstanceScope({ effectiveRoot: () => root, childInstanceMode: () => 'inherit',
      rawProviderAt: () => null });
    if (scope.stateDir !== root || scope.configDir !== root) throw new Error('Unsafe LLM child scope');
    if (!dir) {
      const path = mkdtempSync(join(root, 'llm-run-'));
      const row = { maxCalls: budget.maxCalls, maxWallMs: budget.maxWallMs, spent: local,
        deadline: Date.now() + budget.maxWallMs - elapsed(), cassette: basename(file) };
      writeFileSync(join(path, 'run.json'), JSON.stringify(row), { flag: 'wx', mode: 0o600 });
      published = row;
      dir = path;
    }
    return { HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_CONFIG_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'test',
      ELANOUS_NEXUS_DIR: '', ELANOUS_SESSION_ROOT: '', ELANOUS_TEST_STATE_DIR: root,
      ELANOUS_SIM_UNIVERSE: '1', ELANOUS_SIM_LLM_RUN: basename(dir) };
  }
  return { calls, elapsed, claim, budget, childEnvironment };
}
