import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSeatMigrateLaunchSpec, runSeatMigrateCli, verifyFooterModel } from '../../../els/seat-migrate.js';
import { simCli } from '../../in-process-cli.js';
import { runSimWorlds } from '../kernel.js';

const SEEDS = [1, 2, 3, 4, 5] as const;

describe('ELS-SEAT-MIGRATE-ONE-COMMAND (seeds 1-5 × legacy & graph)', () => {
  for (const engine of ['legacy', 'graph'] as const) {
    test(`E-SEAT-MIGRATE-ONE-COMMAND passes seeds 1..5 on ${engine} engine`, async () => {
      for (const seed of SEEDS) {
        const root = mkdtempSync(join(tmpdir(), `sim-els-migrate-${engine}-s${seed}-`));
        try {
          const result = await runSimWorlds({
            worldId: 'els',
            seed,
            engine,
            only: 'E-SEAT-MIGRATE-ONE-COMMAND',
            stateRoot: root,
            runId: `seat-migrate-${engine}-s${seed}`,
            expectBaseFile: null,
            isolate: 'inline',
          });
          expect(result.ok).toBe(true);
          expect(result.scenarios.map((row) => [row.scenario, row.verdict])).toEqual([
            ['E-SEAT-MIGRATE-ONE-COMMAND', 'pass'],
          ]);
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }
    });
  }

  test('buildSeatMigrateLaunchSpec pins runtime/model and refuses global fallback', () => {
    const elnOk = buildSeatMigrateLaunchSpec({
      seat: 'hand-01',
      runtime: 'eln',
      cwd: '/tmp/seats/HAND-01',
      workspace: 'HND',
      provider: 'anthropic',
      model: 'sim-pinned-model-a',
      envRefs: ['ANTHROPIC_API_KEY'],
    });
    expect(elnOk.ok).toBe(true);
    if (elnOk.ok) {
      expect(elnOk.spec.argv).toEqual(['eln', '--provider', 'anthropic', '--model', 'sim-pinned-model-a']);
      expect(elnOk.spec.pinEnv.ELANOUS_IGNORE_GLOBAL_MODEL).toBe('1');
      expect(elnOk.spec.pinEnv.ELANOUS_PIN_MODEL).toBe('sim-pinned-model-a');
    }

    const noProvider = buildSeatMigrateLaunchSpec({
      seat: 'HAND-01',
      runtime: 'eln',
      cwd: '/tmp/seats/HAND-01',
      workspace: 'HND',
      model: 'sim-pinned-model-a',
    });
    expect(noProvider.ok).toBe(false);

    const badFooter = verifyFooterModel('Turn idle · Model sim-global-wrong · Queue 0 · Bg 0', 'sim-pinned-model-a');
    expect(badFooter.verified).toBe(false);
    expect(badFooter.observed).toBe('sim-global-wrong');

    const goodFooter = verifyFooterModel('Turn idle · Model anthropic/sim-pinned-model-a · Queue 0 · Bg 0', 'sim-pinned-model-a');
    expect(goodFooter.verified).toBe(true);
  });

  test('els seat migrate CLI dry-run validates pinned spec & canonical HANDOFF and live mode fails closed without bound supervisor', async () => {
    const root = mkdtempSync(join(tmpdir(), 'els-seat-migrate-cli-'));
    try {
      const stateRoot = join(root, 'seat-state');
      mkdirSync(join(root, 'seats', 'HAND-TEST'), { recursive: true });
      mkdirSync(join(stateRoot, 'HAND-TEST'), { recursive: true });
      writeFileSync(join(stateRoot, 'HAND-TEST', 'HANDOFF.md'), '# HANDOFF HAND-TEST\nReady.');

      const dry = await runSeatMigrateCli({
        seat: 'HAND-TEST',
        stateRoot,
        runtime: 'eln',
        provider: 'anthropic',
        model: 'sim-pinned-model-a',
        dryRun: true,
      });
      expect(dry.exitCode).toBe(0);
      expect(dry.receipt.ok).toBe(true);
      expect(dry.receipt.globalModelIgnored).toBe(true);

      const live = await runSeatMigrateCli({
        seat: 'HAND-TEST',
        stateRoot,
        runtime: 'eln',
        provider: 'anthropic',
        model: 'sim-pinned-model-a',
      });
      expect(live.exitCode).toBe(1);
      expect(live.receipt.ok).toBe(false);

      const help = await simCli(['side', 'seat', 'migrate', '--help'], {
        mode: 'spawn',
        allowPaths: [['side', 'seat', 'migrate']],
        stateRoot: root,
        cwd: root,
        env: { NODE_ENV: 'development', NO_COLOR: '1' },
      });
      expect(help.exitCode).toBe(0);
      expect(help.stdout).toContain('--runtime');
      expect(help.stdout).toContain('--model');
      expect(help.stdout).toContain('--dry-run');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
