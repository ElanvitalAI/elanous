// HQ-PROMOTE-LINT-SCOPE (0.4.3 P1) —
//   - Splits federation lint into move-blocking (tier-1 ledger integrity, lease, address book, declaration)
//     vs non-move warnings (e.g. liaison-loop-missing for MEMORY-STEWARD).
//   - Synthetic non-move lint error 1 -> promotion check PASSES + emits 1 Guardian incident.
//   - Tier-1 ledger integrity error or move-blocking lint error -> REFUSED.
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listSeatRequests } from '../seat-dispatch/seat-request-ledger.js';
import {
  checkPromotionMirror,
  classifyPromotionLintFindings,
  isMoveBlockingLintCode,
  promoteHq,
  writeGuardianLintIncident,
  type GuardianLintWarningIncident,
  type PromoteRunner,
} from './promote.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const STANDBY_HOST = 'hq-standby';
const MIRROR_TAG = '20261201-112000';

function createMirrorFixture(lintFindingsJson: string | null, lintRc: number) {
  const dir = mkdtempSync(join(tmpdir(), 'hq-promote-lint-scope-'));
  temps.push(dir);
  const mirror = join(dir, '.elanous-hqstate-mirror');
  mkdirSync(join(mirror, 'release'), { recursive: true });
  mkdirSync(join(mirror, 'msg'), { recursive: true });
  for (const [rel, table] of [['release/features.sqlite', 'features'], ['msg/messages.db', 'msg_messages']] as const) {
    const db = new Database(join(mirror, rel));
    db.run(`create table ${table} (id integer primary key, body text)`);
    db.run(`insert into ${table} (body) values ('ok')`);
    db.close();
  }
  writeFileSync(join(mirror, 'federation.yaml'), 'version: 1\n');
  const stampSec = Math.floor(Date.now() / 1000) - 30; // 출처: src/hq/promote.test.ts (fresh mirror within 30m)
  writeFileSync(join(mirror, '.mirror-applied'), `${stampSec} ${MIRROR_TAG}\n`);

  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const payloadFile = join(dir, 'lint-out.json');
  if (lintFindingsJson !== null) writeFileSync(payloadFile, lintFindingsJson, 'utf8');
  writeFileSync(
    join(bin, 'elanous'),
    [
      '#!/bin/sh',
      'case "$*" in',
      '  "federation lint --file "*)',
      lintFindingsJson !== null ? `    cat "${payloadFile}"` : '    :',
      `    exit ${lintRc}`,
      '    ;;',
      'esac',
      'exit 9',
      '',
    ].join('\n'),
  );
  chmodSync(join(bin, 'elanous'), 0o700);
  const env = { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH ?? ''}` };

  const runner: PromoteRunner = {
    lease: () => ({ holder: STANDBY_HOST, generation: 2, expired: false }),
    run(_host, script) {
      if (script.includes('HQ_PROMOTE_MAX_AGE_SECONDS=')) {
        const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', env, timeout: 60_000 });
        return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
      }
      if (script.includes('index.html')) return { status: 0, stdout: 'index.html present\n', stderr: '' };
      if (script.includes('codex mcp list')) return { status: 0, stdout: 'MCP entries=1\n', stderr: '' };
      if (script.includes('hq promote --help')) return { status: 0, stdout: `host=${STANDBY_HOST}\n`, stderr: '' };
      return { status: 0, stdout: 'ok\n', stderr: '' };
    },
  };
  return { dir, mirror, runner };
}

describe('HQ-PROMOTE-LINT-SCOPE', () => {
  test('classification separates move-blocking errors from non-move warnings and stays fail-closed on opaque non-zero exits', () => {
    expect(isMoveBlockingLintCode('declaration')).toBe(true);
    expect(isMoveBlockingLintCode('dead-address-seat')).toBe(true);
    expect(isMoveBlockingLintCode('ledger-integrity')).toBe(true);
    expect(isMoveBlockingLintCode('lease-conflict')).toBe(true);
    expect(isMoveBlockingLintCode('liaison-loop-missing')).toBe(false);
    expect(isMoveBlockingLintCode('rnr-stage-missing')).toBe(false);

    const mixed = classifyPromotionLintFindings([
      { level: 'error', code: 'liaison-loop-missing', message: 'loop agent memory-steward (MEMORY-STEWARD) is not an actor' },
      { level: 'error', code: 'dead-address-seat', message: 'seats.DEAD: address book conflict' },
    ], 1);
    expect(mixed.blocking.map((f) => f.code)).toEqual(['dead-address-seat']);
    expect(mixed.warnings.map((f) => f.code)).toEqual(['liaison-loop-missing']);
    expect(mixed.opaqueFailure).toBe(false);

    const opaque = classifyPromotionLintFindings([], 1);
    expect(opaque.opaqueFailure).toBe(true);
    expect(opaque.blocking.map((f) => f.code)).toEqual(['lint-exit-opaque']);
  });

  test('synthetic non-move lint error (MEMORY-STEWARD actor missing) passes promotion check and emits 1 Guardian incident', () => {
    const findings = JSON.stringify([
      { level: 'error', code: 'liaison-loop-missing', message: 'loop agent memory-steward (MEMORY-STEWARD) is not an actor in liaison-map.yaml' },
    ]);
    const fx = createMirrorFixture(findings, 1);
    const incidents: GuardianLintWarningIncident[] = [];

    const check = checkPromotionMirror(STANDBY_HOST, fx.runner, 1800, { // 출처: src/hq/promote.ts (mirrorAgeLimits().planned)
      onLintWarning: (inc) => { incidents.push(inc); },
    });
    expect(check.ok, check.measurement).toBe(true);
    expect(check.measurement).toContain('lint=0(warn=1)');
    expect(incidents).toHaveLength(1);
    expect(incidents[0]!.warnings[0]!.code).toBe('liaison-loop-missing');
    expect(incidents[0]!.text).toContain('MEMORY-STEWARD');

    // Also passes full promoteHq dry-run and records incident idempotently into Guardian seat-requests ledger.
    const stateRoot = join(fx.dir, 'state');
    const firstWrite = writeGuardianLintIncident(incidents[0]!, stateRoot);
    const secondWrite = writeGuardianLintIncident(incidents[0]!, stateRoot);
    expect(firstWrite.created).toBe(true);
    expect(secondWrite.created).toBe(false);
    const rows = listSeatRequests(stateRoot);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ seat: 'GUARDIAN', source: 'hq-promote-lint-scope', key: incidents[0]!.key });

    const promoted = promoteHq(STANDBY_HOST, false, fx.runner, {
      onLintWarning: (inc) => { writeGuardianLintIncident(inc, stateRoot); },
    });
    expect(promoted.ok, JSON.stringify(promoted.lines)).toBe(true);
    expect(promoted.lines.find((l) => l.step === '② mirror freshness')?.status).toBe('done');
  });

  test('tier-1 ledger integrity error and move-blocking lint errors are refused', () => {
    // 1. Tier-1 SQLite integrity corruption -> refused even when lint exits 0
    const fxCorrupt = createMirrorFixture('[]', 0);
    writeFileSync(join(fxCorrupt.mirror, 'msg', 'corrupt.db'), 'not a valid sqlite file');
    const corruptCheck = checkPromotionMirror(STANDBY_HOST, fxCorrupt.runner);
    expect(corruptCheck.ok).toBe(false);
    expect(corruptCheck.measurement).toContain('bad=msg/corrupt.db');

    // 2. Move-blocking lint error (address-book / declaration) -> refused
    const blockingFindings = JSON.stringify([
      { level: 'error', code: 'dead-address-seat', message: 'seats.GHOST: dead address conflict in addresses.yaml' },
    ]);
    const fxBlocking = createMirrorFixture(blockingFindings, 1);
    const incidents: GuardianLintWarningIncident[] = [];
    const blockingCheck = checkPromotionMirror(STANDBY_HOST, fxBlocking.runner, 1800, { // 출처: src/hq/promote.ts
      onLintWarning: (inc) => { incidents.push(inc); },
    });
    expect(blockingCheck.ok).toBe(false);
    expect(blockingCheck.measurement).toContain('blocking=dead-address-seat');
    expect(incidents).toHaveLength(0);

    // 3. Opaque non-zero lint exit with empty stdout -> fail-closed refusal
    const fxOpaque = createMirrorFixture(null, 1);
    const opaqueCheck = checkPromotionMirror(STANDBY_HOST, fxOpaque.runner);
    expect(opaqueCheck.ok).toBe(false);
    expect(opaqueCheck.measurement).toContain('lint=1');
  });
});
