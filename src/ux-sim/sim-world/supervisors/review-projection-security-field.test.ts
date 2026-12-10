import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { runReviewProjectionParity } from './review-projection-security-field.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/review-projection-security-field.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/review-projection-security-field.json');
const SCENARIO_ID = 'REVIEW-PROJECTION-SECURITY-FIELD';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('REVIEW-PROJECTION-SECURITY-FIELD real-entrypoint regression', () => {
  for (const seed of [1, 2, 3]) {
    test(`seed ${seed} preserves zero & nonzero securityFindings parity and shared reviewId on both engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-sec-field-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: SCENARIO_ID,
        seed,
        engine: 'both',
        expectFile: SHARD_EXPECT,
        expectBaseFile: null,
        runDir,
      });
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    }, 20_000);
  }

  test('direct isolated regression checks literal ledger/file parity and E1 unchanged behavior', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sec-field-direct-'));
    temps.push(root);
    const res = await runReviewProjectionParity(root, 7);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.report.zeroReviewId).not.toBe(res.report.oneReviewId);
      const zeroJson = JSON.parse(readFileSync(res.report.zeroFile, 'utf8')) as Record<string, unknown>;
      const oneJson = JSON.parse(readFileSync(res.report.oneFile, 'utf8')) as Record<string, unknown>;
      expect(zeroJson.securityFindings).toEqual([]);
      expect(zeroJson.reviewId).toBe(res.report.zeroReviewId);
      expect(zeroJson.ledgerId).toBe(res.report.zeroReviewId);
      expect(oneJson.securityFindings).toEqual([
        {
          text: 'Unredacted API token printed to log in seed 7',
          class: 'core',
          kind: 'security-only',
          securityClass: 'secret-leak',
        },
      ]);
      expect(oneJson.reviewId).toBe(res.report.oneReviewId);
      expect(oneJson.ledgerId).toBe(res.report.oneReviewId);
    }
  });

  test('real product CLI via simCli binds temporary --config-dir and exposes self review', async () => {
    const cfgDir = mkdtempSync(join(tmpdir(), 'sec-field-cli-cfg-'));
    temps.push(cfgDir);
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain(SCENARIO_ID);
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries[`supervisors/${SCENARIO_ID}`]?.expect).toBe('green');

    const whereOut = await simCli(
      ['--config-dir', cfgDir, 'where'],
      { mode: 'spawn', allowPaths: [['where']], env: { ELANOUS_CONFIG_DIR: undefined } },
    );
    expect(whereOut.exitCode).toBe(0);
    expect(whereOut.stdout).toContain(cfgDir);

    const helpOut = await simCli(
      ['--config-dir', cfgDir, 'self', 'review', '--help'],
      { mode: 'spawn', allowPaths: [['self', 'review']], env: { ELANOUS_CONFIG_DIR: undefined } },
    );
    expect(helpOut.exitCode, `${helpOut.stdout}\n${helpOut.stderr}`).toBe(0);
    expect(helpOut.stdout).toContain('--json');
  }, 60_000);
});
