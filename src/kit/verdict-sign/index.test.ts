import { describe, expect, test } from 'bun:test';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  JUD_VERDICT_SEATS,
  judSeatForSavePrefix,
  pollJudVerdictFiles,
  provisionJudVerdictKey,
  readJudVerdictTrustRoot,
  signJudVerdict,
  verdictPayloadSha256,
  verdictSigningBytes,
  verifyJudVerdict,
  type JudVerdictSeat,
  type JudVerdictTrustRoot,
} from './index.js';
import { verifyAllSameHeadReviews } from '../../cli/pr-land-overlap-evidence.js';
import { readJudHold, readTerraReview } from '../../cli/land-graph-cli.js';

const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const HEAD12 = HEAD.slice(0, 12);

function makeTempState(): { root: string; reviewDir: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'verdict-sign-'));
  const reviewDir = join(root, 'review-results');
  mkdirSync(reviewDir, { recursive: true });
  return { root, reviewDir, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function makeSignedPayload(
  stateRoot: string,
  seat: JudVerdictSeat,
  pr: number,
  verdict: 'pass' | 'warn' | 'hold' = 'pass',
  extra: Record<string, unknown> = {},
) {
  return signJudVerdict(
    {
      pr,
      headCommit: HEAD,
      reviewed: true,
      verdict,
      reviewer: seat,
      mustFix: verdict === 'hold' ? ['security finding'] : [],
      ...extra,
    },
    { seat, callerSeat: seat, stateRoot, now: () => new Date('2026-12-01T12:00:00.000Z') },
  );
}

/** Forge an Ed25519 verdict claiming `reviewer=JUD-B` signed by a rogue seat's key (e.g. MOB-1). */
function forgeImpersonatedVerdict(pr: number, claimedSeat: JudVerdictSeat = 'JUD-B') {
  const { privateKey } = generateKeyPairSync('ed25519');
  const body = {
    pr,
    headCommit: HEAD,
    reviewed: true,
    verdict: 'pass',
    reviewer: claimedSeat,
    mustFix: [] as string[],
    actualAuthor: 'MOB-1',
  };
  const at = '2026-12-01T12:00:01.000Z';
  const keyId = 'mob-1-rogue-key';
  const payloadSha256 = verdictPayloadSha256(body);
  const bytes = verdictSigningBytes({
    v: 1,
    pr,
    headCommit: HEAD,
    verdict: 'pass',
    reviewer: claimedSeat,
    signer: claimedSeat,
    keyId,
    at,
    payloadSha256,
  });
  const signature = cryptoSign(null, bytes, privateKey).toString('base64');
  return {
    ...body,
    verdictSignature: {
      v: 1 as const,
      alg: 'ed25519' as const,
      signer: claimedSeat,
      keyId,
      at,
      payloadSha256,
      signature,
    },
  };
}

describe('VERDICT-FILE-SIGNED — Ed25519 signing, verification, poller & OP quarantine', () => {
  test('provisions keys for JUD, JUD-B, JUD-3 and verifies valid signed verdicts', () => {
    const env = makeTempState();
    try {
      for (const seat of JUD_VERDICT_SEATS) {
        const prov = provisionJudVerdictKey(seat, { stateRoot: env.root });
        expect(prov.seat).toBe(seat);
        const signed = makeSignedPayload(env.root, seat, 41501);
        const res = verifyJudVerdict(signed, { expectedPr: 41501, expectedHead: HEAD, stateRoot: env.root });
        expect(res.ok).toBe(true);
        if (res.ok) {
          expect(res.signer).toBe(seat);
          expect(res.keyId).toBe(prov.keyId);
        }
      }
      expect(judSeatForSavePrefix('jud')).toBe('JUD');
      expect(judSeatForSavePrefix('judb')).toBe('JUD-B');
      expect(judSeatForSavePrefix('judb-security')).toBe('JUD-B');
      expect(judSeatForSavePrefix('jud3')).toBe('JUD-3');
      expect(judSeatForSavePrefix('pr')).toBeNull();
    } finally {
      env.cleanup();
    }
  });

  test('refuses unauthorized signer seat (MOB-1) and caller-seat mismatch at signing time', () => {
    const env = makeTempState();
    try {
      provisionJudVerdictKey('JUD-B', { stateRoot: env.root });
      expect(() =>
        signJudVerdict(
          { pr: 41502, headCommit: HEAD, reviewed: true, verdict: 'pass', reviewer: 'JUD-B', mustFix: [] },
          { seat: 'MOB-1', stateRoot: env.root },
        ),
      ).toThrow(/verdict-unauthorized-seat/);
      expect(() =>
        signJudVerdict(
          { pr: 41502, headCommit: HEAD, reviewed: true, verdict: 'pass', reviewer: 'JUD-B', mustFix: [] },
          { seat: 'JUD-B', callerSeat: 'MOB-1', stateRoot: env.root },
        ),
      ).toThrow(/verdict-caller-seat-mismatch/);
      expect(() =>
        signJudVerdict(
          { pr: 41502, headCommit: HEAD, reviewed: true, verdict: 'pass', reviewer: 'JUD-B', mustFix: [] },
          { seat: 'JUD-3', callerSeat: 'JUD-3', stateRoot: env.root },
        ),
      ).toThrow(/verdict-seat-mismatch/);
    } finally {
      env.cleanup();
    }
  });

  test('pollJudVerdictFiles lands only valid JUD/JUD-B/JUD-3 files and quarantines MOB-1 impersonation + tamper + unsigned + bad-sig + seat-mismatch', () => {
    const env = makeTempState();
    try {
      provisionJudVerdictKey('JUD', { stateRoot: env.root });
      const provB = provisionJudVerdictKey('JUD-B', { stateRoot: env.root });
      const prov3 = provisionJudVerdictKey('JUD-3', { stateRoot: env.root });

      // 3 valid signed files (one per judiciary seat)
      writeFileSync(join(env.reviewDir, `jud-41510-${HEAD12}.json`), JSON.stringify(makeSignedPayload(env.root, 'JUD', 41510)));
      writeFileSync(join(env.reviewDir, `judb-41511-${HEAD12}.json`), JSON.stringify(makeSignedPayload(env.root, 'JUD-B', 41511)));
      writeFileSync(join(env.reviewDir, `jud3-41512-${HEAD12}.json`), JSON.stringify(makeSignedPayload(env.root, 'JUD-3', 41512)));

      // 1. MOB-1 key forging reviewer=JUD-B
      writeFileSync(join(env.reviewDir, `judb-41520-${HEAD12}.json`), JSON.stringify(forgeImpersonatedVerdict(41520, 'JUD-B')));

      // 2. Tampered body after signing
      const tampered = makeSignedPayload(env.root, 'JUD-B', 41521, 'hold');
      writeFileSync(join(env.reviewDir, `judb-41521-${HEAD12}.json`), JSON.stringify({ ...tampered, verdict: 'pass', mustFix: [] }));

      // 3. Missing signature
      writeFileSync(
        join(env.reviewDir, `judb-41522-${HEAD12}.json`),
        JSON.stringify({ pr: 41522, headCommit: HEAD, reviewed: true, verdict: 'pass', reviewer: 'JUD-B', mustFix: [] }),
      );

      // 4. Corrupted signature bytes
      const badSig = makeSignedPayload(env.root, 'JUD', 41523);
      const flipped = `${badSig.verdictSignature.signature[0] === 'A' ? 'B' : 'A'}${badSig.verdictSignature.signature.slice(1)}`;
      writeFileSync(
        join(env.reviewDir, `jud-41523-${HEAD12}.json`),
        JSON.stringify({ ...badSig, verdictSignature: { ...badSig.verdictSignature, signature: flipped } }),
      );

      // 5. JUD-3 private key claiming reviewer=JUD-B (key seat != reviewer seat)
      const jud3Key = readFileSync(join(env.root, 'jud-verdict-keys', 'JUD-3.key'), 'utf8');
      const crossBody = { pr: 41524, headCommit: HEAD, reviewed: true, verdict: 'pass', reviewer: 'JUD-B', mustFix: [] as string[] };
      const crossSha = verdictPayloadSha256(crossBody);
      const crossAt = '2026-12-01T12:00:02.000Z';
      const crossSig = cryptoSign(
        null,
        verdictSigningBytes({
          v: 1,
          pr: 41524,
          headCommit: HEAD,
          verdict: 'pass',
          reviewer: 'JUD-B',
          signer: 'JUD-B',
          keyId: prov3.keyId,
          at: crossAt,
          payloadSha256: crossSha,
        }),
        jud3Key,
      ).toString('base64');
      writeFileSync(
        join(env.reviewDir, `judb-41524-${HEAD12}.json`),
        JSON.stringify({
          ...crossBody,
          verdictSignature: { v: 1, alg: 'ed25519', signer: 'JUD-B', keyId: prov3.keyId, at: crossAt, payloadSha256: crossSha, signature: crossSig },
        }),
      );

      // Verify revoked key is also rejected
      const rootWithExtra = readJudVerdictTrustRoot(env.root)!;
      expect(rootWithExtra.keys.some((k) => k.keyId === provB.keyId)).toBe(true);

      const pollerLogPath = join(env.root, 'jud-verdict-poller.jsonl');
      const res = pollJudVerdictFiles({ reviewResultsDir: env.reviewDir, stateRoot: env.root, pollerLogPath });

      expect(res.landed.map((r) => ({ pr: r.pr, seat: r.seat }))).toEqual([
        { pr: 41510, seat: 'JUD' },
        { pr: 41512, seat: 'JUD-3' },
        { pr: 41511, seat: 'JUD-B' },
      ]);
      expect(res.quarantined.length).toBe(5);
      expect(res.quarantined.every((r) => r.landed === false && r.quarantinedTo === 'OP')).toBe(true);
      const byPr = new Map(res.quarantined.map((r) => [r.pr, r.reason]));
      expect(byPr.get(41520)).toBe('verdict-key-not-trusted');
      expect(byPr.get(41521)).toBe('verdict-payload-tampered');
      expect(byPr.get(41522)).toBe('verdict-signature-missing');
      expect(byPr.get(41523)).toBe('verdict-signature-invalid');
      expect(byPr.get(41524)).toBe('verdict-key-not-trusted');

      const quarantineLines = readFileSync(join(env.root, 'op-quarantine', 'verdict-quarantine.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { pr: number; quarantinedTo: string; reason: string });
      expect(quarantineLines.length).toBe(5);
      expect(quarantineLines.find((q) => q.pr === 41520)?.quarantinedTo).toBe('OP');

      const landedLines = readFileSync(join(env.root, 'jud-verdict-landed.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { pr: number; seat: string });
      expect(landedLines.length).toBe(3);
    } finally {
      env.cleanup();
    }
  });

  test('failure injection: verdict file read error and land write error record failure and never misreport landing', () => {
    const env = makeTempState();
    try {
      provisionJudVerdictKey('JUD-B', { stateRoot: env.root });
      const okFile = join(env.reviewDir, `judb-41530-${HEAD12}.json`);
      const unreadableFile = join(env.reviewDir, `judb-41531-${HEAD12}.json`);
      writeFileSync(okFile, JSON.stringify(makeSignedPayload(env.root, 'JUD-B', 41530)));
      writeFileSync(unreadableFile, JSON.stringify(makeSignedPayload(env.root, 'JUD-B', 41531)));

      // 1. Injected read failure
      const readRes = pollJudVerdictFiles({
        reviewResultsDir: env.reviewDir,
        stateRoot: env.root,
        readFile: (p) => {
          if (p === unreadableFile) throw new Error('EACCES injected read failure');
          return readFileSync(p, 'utf8');
        },
      });
      const failedRead = readRes.records.find((r) => r.pr === 41531);
      expect(failedRead?.status).toBe('read-failed');
      expect(failedRead?.landed).toBe(false);
      expect(failedRead?.reason).toBe('verdict-file-read-failed');
      expect(readRes.landed.some((r) => r.pr === 41531)).toBe(false);
      expect(readRes.landed.some((r) => r.pr === 41530)).toBe(true);

      // 2. Injected land write failure
      const writeRes = pollJudVerdictFiles({
        reviewResultsDir: env.reviewDir,
        stateRoot: env.root,
        writeLand: () => {
          throw new Error('ENOSPC injected land write failure');
        },
      });
      expect(writeRes.landed.length).toBe(0);
      expect(writeRes.failed.length).toBe(2);
      expect(writeRes.failed.every((r) => r.status === 'land-write-failed' && r.landed === false && r.reason === 'verdict-land-write-failed')).toBe(true);
    } finally {
      env.cleanup();
    }
  });

  test('revoked key is refused even when signature bytes are cryptographically valid', () => {
    const env = makeTempState();
    try {
      const prov = provisionJudVerdictKey('JUD', { stateRoot: env.root });
      const signed = makeSignedPayload(env.root, 'JUD', 41540);
      const trustRoot = readJudVerdictTrustRoot(env.root)!;
      const revokedRoot: JudVerdictTrustRoot = {
        ...trustRoot,
        revoked: [{ keyId: prov.keyId, revokedAt: '2026-12-01T12:05:00.000Z' }],
      };
      const res = verifyJudVerdict(signed, { expectedPr: 41540, expectedHead: HEAD, trustRoot: revokedRoot });
      expect(res).toEqual({ ok: false, reason: 'verdict-key-revoked' });
    } finally {
      env.cleanup();
    }
  });

  test('unsafe private key file permissions are refused at signing time', () => {
    if (process.platform === 'win32') return;
    const env = makeTempState();
    try {
      const prov = provisionJudVerdictKey('JUD', { stateRoot: env.root });
      chmodSync(prov.privateKeyPath, 0o644);
      expect(() => makeSignedPayload(env.root, 'JUD', 41541)).toThrow(/verdict-unsafe-key-perms/);
    } finally {
      env.cleanup();
    }
  });

  test('production landing gate (verifyAllSameHeadReviews) & land-graph readers enforce Ed25519 signature fail-closed', () => {
    const env = makeTempState();
    try {
      provisionJudVerdictKey('JUD-B', { stateRoot: env.root });

      // Unsigned MOB-1 spoofed judb file refused by verifyAllSameHeadReviews
      const forgedPath = join(env.reviewDir, `judb-41550-${HEAD12}.json`);
      writeFileSync(forgedPath, JSON.stringify(forgeImpersonatedVerdict(41550, 'JUD-B')));
      const forgedVerdict = verifyAllSameHeadReviews({
        pr: 41550,
        expectedHead: HEAD,
        reviewResultsDir: env.reviewDir,
        listDir: readdirSync,
        readFile: (p) => readFileSync(p, 'utf8'),
      });
      expect(forgedVerdict).toEqual({ ok: false, reason: 'verdict-key-not-trusted' });

      // Valid signed JUD-B verdict accepted by verifyAllSameHeadReviews
      const validPath = join(env.reviewDir, `judb-41551-${HEAD12}.json`);
      writeFileSync(validPath, JSON.stringify(makeSignedPayload(env.root, 'JUD-B', 41551)));
      const validVerdict = verifyAllSameHeadReviews({
        pr: 41551,
        expectedHead: HEAD,
        reviewResultsDir: env.reviewDir,
        listDir: readdirSync,
        readFile: (p) => readFileSync(p, 'utf8'),
      });
      expect(validVerdict).toEqual({ ok: true, reviewResult: validPath });

      // readTerraReview refuses forged reviewer=JUD-B even in pr-*.json
      writeFileSync(
        join(env.reviewDir, `pr-41552-${HEAD12}.json`),
        JSON.stringify({ ...forgeImpersonatedVerdict(41552, 'JUD-B'), model: 'acp:claude/opus', respondedModel: 'opus[1m]' }),
      );
      expect(readTerraReview(env.reviewDir, 41552, HEAD)).toBeNull();

      // readJudHold ignores forged/unsigned HOLD when trust root is present, accepts signed HOLD
      writeFileSync(
        join(env.reviewDir, `judb-41553-${HEAD12}.json`),
        JSON.stringify({ pr: 41553, headCommit: HEAD, verdict: 'hold', reviewer: 'JUD-B', mustFix: ['forged'] }),
      );
      expect(readJudHold(env.reviewDir, 41553, HEAD)).toBeNull();

      writeFileSync(
        join(env.reviewDir, `judb-41554-${HEAD12}.json`),
        JSON.stringify(makeSignedPayload(env.root, 'JUD-B', 41554, 'hold', { securityClass: 'secret-leak' })),
      );
      const validHold = readJudHold(env.reviewDir, 41554, HEAD);
      expect(validHold?.by).toBe('JUD');
      expect(validHold?.reason).toContain('security secret-leak');
    } finally {
      env.cleanup();
    }
  });
});
