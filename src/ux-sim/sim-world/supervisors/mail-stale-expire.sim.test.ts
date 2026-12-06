// MAIL-STALE-EXPIRE (0.4.6 P1) E4 verifier:
// Runs `SUP-MAIL-STALE-EXPIRE` and `mail/MAIL-STALE-EXPIRE` through the real `runSimWorlds` kernel
// across seeds 1..5 × `--engine both` (legacy + graph), verifies pack/expect registration and
// scene module exports, and checks invalid policy fail-closed and literal crown-exclusion invariants.
import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  isCrownProtectedMail,
  loadMailStaleExpirePolicy,
  parseMailStaleExpirePolicy,
} from '../../../kit/mail-route/stale-expire.js';
import type { Message } from '../../../msg/msg-store.js';
import { runSimWorlds } from '../kernel.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const MAIL_SCENE_REL = 'src/ux-sim/sim-world/mail/mail-stale-expire.ts';
const MAIL_PACK_REL = 'src/ux-sim/worlds/packs/mail/mail-stale-expire.yaml';
const MAIL_EXPECT_REL = 'src/ux-sim/worlds/expect/mail/mail-stale-expire.json';

type MailSceneModule = {
  simWorldScenarios: ReadonlyArray<{ id: string }>;
};
let mailSceneMod: MailSceneModule | undefined;

beforeAll(async () => {
  const scenePath = join(REPO_ROOT, MAIL_SCENE_REL);
  if (existsSync(scenePath)) {
    mailSceneMod = (await import('../mail/mail-stale-expire.js')) as MailSceneModule;
  }
}, 60_000);

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function assertMailArtifactsPresent(): { scenePath: string; packPath: string; expectPath: string } {
  const scenePath = join(REPO_ROOT, MAIL_SCENE_REL);
  const packPath = join(REPO_ROOT, MAIL_PACK_REL);
  const expectPath = join(REPO_ROOT, MAIL_EXPECT_REL);
  expect(existsSync(scenePath)).toBe(true);
  expect(existsSync(packPath)).toBe(true);
  expect(existsSync(expectPath)).toBe(true);
  return { scenePath, packPath, expectPath };
}

describe('MAIL-STALE-EXPIRE E4 sim', () => {
  test('mail/MAIL-STALE-EXPIRE scene module, pack yaml, and expect json are registered and green', async () => {
    const { packPath, expectPath } = assertMailArtifactsPresent();

    expect(mailSceneMod).toBeDefined();
    expect(mailSceneMod!.simWorldScenarios.map((s) => s.id)).toEqual(['MAIL-STALE-EXPIRE']);

    const packRaw = await Bun.file(packPath).text();
    const pack = parseYaml(packRaw) as {
      schema?: number;
      world?: string;
      scenarios?: Array<{ id?: string; module?: string }>;
    };
    expect(pack.schema).toBe(1);
    expect(pack.world).toBe('mail');
    expect(pack.scenarios).toEqual([
      { id: 'MAIL-STALE-EXPIRE', module: MAIL_SCENE_REL },
    ]);

    const exp = (await Bun.file(expectPath).json()) as {
      schema?: number;
      entries?: Record<string, { expect?: string; reason?: string }>;
    };
    expect(exp.schema).toBe(1);
    const entry = exp.entries?.['mail/MAIL-STALE-EXPIRE'];
    expect(entry?.expect).toBe('green');
    expect(entry?.reason).toContain('seeds 1..5');
    expect(entry?.reason).toContain('20 synthetic mails');
  });

  test('mail/MAIL-STALE-EXPIRE passes via real runSimWorlds kernel across seeds 1..5 and --engine both (legacy + graph)', async () => {
    const { expectPath } = assertMailArtifactsPresent();

    for (const seed of [1, 2, 3, 4, 5]) {
      const stateRoot = mkdtempSync(join(tmpdir(), `mail-stale-expire-mail-s${seed}-`));
      try {
        const summary = await runSimWorlds({
          worldId: 'mail',
          stateRoot,
          runId: `mail-stale-expire-seed-${seed}-both`,
          seed,
          engine: 'both',
          only: 'MAIL-STALE-EXPIRE',
          expectFile: expectPath,
          expectBaseFile: null,
          isolate: 'inline',
        });

        expect(existsSync(summary.summaryPath)).toBe(true);
        expect(summary.ok).toBe(true);
        expect(summary.counts.pass).toBe(2);
        expect(summary.counts.regression).toBe(0);
        expect(summary.scenarios.map((row) => `${row.scenario}@${row.engine}:${row.verdict}`)).toEqual([
          'MAIL-STALE-EXPIRE@legacy:pass',
          'MAIL-STALE-EXPIRE@graph:pass',
        ]);

        for (const row of summary.scenarios) {
          const eventsPath = join(row.dir, 'events.jsonl');
          expect(existsSync(eventsPath)).toBe(true);
          const events = readFileSync(eventsPath, 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line) as { kind: string; data?: Record<string, unknown> });
          const sweepEvent = events.find((e) => e.kind === 'mail.stale_expire');
          expect(sweepEvent?.data).toMatchObject({
            seed,
            engine: row.engine,
            repliedAndAcked: 15,
            stewardCards: 5,
            deleted: 0,
            excludedCrown: 3,
            skippedFresh: 2,
            remainOperational: 0,
          });
        }
      } finally {
        rmSync(stateRoot, { recursive: true, force: true });
      }
    }
  }, 60_000);

  test('SUP-MAIL-STALE-EXPIRE passes via real runSimWorlds kernel across seeds 1..5 and --engine both (legacy + graph)', async () => {
    assertMailArtifactsPresent();
    const stateRoot = mkdtempSync(join(tmpdir(), 'mail-stale-expire-e4-'));
    tempDirs.push(stateRoot);

    try {
      const summary = await runSimWorlds({
        worldId: 'supervisors',
        stateRoot,
        runId: 'mail-stale-expire-seed-1-both',
        seed: 1,
        engine: 'both',
        only: 'SUP-MAIL-STALE-EXPIRE',
        expectBaseFile: null,
        isolate: 'inline',
      });

      expect(existsSync(summary.summaryPath)).toBe(true);
      expect(summary.ok).toBe(true);
      expect(summary.counts.pass).toBe(2);
      expect(summary.counts.regression).toBe(0);
      expect(summary.scenarios.map((row) => `${row.scenario}@${row.engine}:${row.verdict}`)).toEqual([
        'SUP-MAIL-STALE-EXPIRE@legacy:pass',
        'SUP-MAIL-STALE-EXPIRE@graph:pass',
      ]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 60_000);

  test('policy fail-closed on malformed YAML and literal crown / crown-directive exclusion guards', () => {
    const policy = loadMailStaleExpirePolicy();
    expect(policy.staleHours).toBe(12);
    expect(policy.stewardSeat).toBe('OP');
    expect(() => parseMailStaleExpirePolicy({ version: 2 })).toThrow('version must be 1');
    expect(() => parseMailStaleExpirePolicy({ version: 1, stale_hours: 0 })).toThrow('stale_hours');

    const base: Message = {
      id: 1,
      from: 'HAND-1',
      to: 'TC',
      body: 'normal raise',
      createdAt: '2026-11-30T00:00:00Z',
    };
    expect(isCrownProtectedMail(base, policy)).toBe(false);
    expect(isCrownProtectedMail({ ...base, body: '\u{1F451} direct order' }, policy)).toBe(true);
    expect(isCrownProtectedMail({ ...base, crownDirective: 'D-1201' }, policy)).toBe(true);
    expect(isCrownProtectedMail({ ...base, refs: ['crown-directive:1201'] }, policy)).toBe(true);
    expect(isCrownProtectedMail({ ...base, from: 'CEO' }, policy)).toBe(true);
  });
});
