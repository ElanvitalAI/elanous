import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { lastRunPath } from '../../../kit/elan-organ/form-source.js';
import type { SimWorldScenario } from '../types.js';

const cliDir = resolve(import.meta.dir, '../../../loop-agent/v5');
const repo = resolve(cliDir, '../../..');

export async function observeElanCliSplit(universeRoot = tmpdir()) {
  const configDir = mkdtempSync(join(universeRoot, 'elan-cli-split-'));
  try {
    const template = 'dev-mission';
    const unknownOrgan = 'hot-file-split-missing';
    const run = (...args: string[]) => spawnElanousSync(['--config-dir', configDir, 'elan', ...args], {
      cwd: repo,
      stateDir: configDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const plan = run('run', template, '--goal', 'Write a brief', '--done-when', 'probe:mission-done', '--dry-run');
    const refused = run('organs', '--run', unknownOrgan, '--json');
    const receiptFile = Bun.file(lastRunPath(configDir, unknownOrgan));
    const receipt = await receiptFile.exists() ? await receiptFile.json() : null;

    const templateModule = Bun.file(join(cliDir, 'elan-template-run.ts'));
    const organModule = Bun.file(join(cliDir, 'elan-organ-run.ts'));
    return {
      templateImplementation: await templateModule.exists() && /^export async function elanDryRun\(/mu.test(await templateModule.text()),
      organImplementation: await organModule.exists() && /^export async function runLiveOrganCli\(/mu.test(await organModule.text()),
      dryRun: plan.status === 0 && String(plan.stdout).includes('template dev-mission · lint ok'),
      missingOrgan: refused.status === 1 && receipt?.outcome === 'error' && receipt?.error === 'no organ hot-file-split-missing',
    };
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-ELAN-CLI-0FDF52',
  title: 'Template planning and live organ execution have separate implementations behind the Elan CLI',
  async run(ctx) {
    const observed = await observeElanCliSplit(ctx.universeRoot);
    ctx.recorder.event('elan-cli-split.end', observed);
    return Object.values(observed).every(Boolean)
      ? { ok: true }
      : { ok: false, reason: 'Elan CLI structure or behavior differs from the contract', diff: JSON.stringify(observed) };
  },
}];
