import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-FEDERATION-CLI-44D827',
  title: 'Federation CLI delegates feature actions and preserves CLI behavior',
  async run({ universeRoot, recorder, seed }) {
    const source = await Bun.file(new URL('../../../cli/federation-cli.ts', import.meta.url)).text();
    const inlineActions = source.match(/\.action\(/g)?.length ?? 0;

    const run = (...args: string[]) => simCli(['--config-dir', universeRoot, 'federation', ...args], {
      mode: 'spawn',
      stateRoot: universeRoot,
      configRoot: universeRoot,
      allowPaths: [['federation', 'export'], ['federation', 'cadence'], ['federation', 'up'], ['federation', 'lint']],
    });
    const declaration = join(universeRoot, 'federation.yaml');
    writeFileSync(declaration, 'version: 1\nroot: /tmp\nseats: {}\nspaces: {}\n');
    const missing = join(universeRoot, `missing-federation-${seed}.yaml`);
    const exportResult = await run('export', '--file', declaration, '--out', declaration);
    const cadence = await run('cadence', '--hours', '169');
    const help = await run('up', '--help');
    const up = await run('up', '--dry-run', '--file', missing);
    const lint = await run('lint', '--json', '--file', missing);
    const missingMessage = 'no federation.yaml (elanous config dir) — eln federation export > it first';
    const observations = {
      inlineActions,
      exportProtectsDeclaration: exportResult.exitCode === 1
        && exportResult.stderr.trimEnd().endsWith('federation export: --out is the live declaration — write a draft elsewhere and review it'),
      cadenceRejectsInvalidHours: cadence.exitCode === 1
        && cadence.stderr.trim() === 'federation cadence: --hours: 1..168',
      upHelp: help.exitCode === 0 && help.stdout.includes('--host <host>'),
      upMissing: up.exitCode === 2 && up.stderr.trim() === missingMessage,
      lintMissing: lint.exitCode === 1 && lint.stdout.includes('"code": "declaration"')
        && lint.stdout.includes(missingMessage),
    };
    recorder.event('federation.cli-split', observations);
    return inlineActions === 0 && observations.exportProtectsDeclaration
      && observations.cadenceRejectsInvalidHours && observations.upHelp && observations.upMissing && observations.lintMissing
      ? { ok: true }
      : { ok: false, diff: JSON.stringify(observations) };
  },
}];
