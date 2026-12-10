// OP-SENDERS-REROUTE (U1) — 5 seeds x 60 mails to OP through the real MsgStore with the shipped table (organ);
// steward fresh then stale — OP box = Director rows only; lost 0.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readCosDoorPolicy } from '../../../kit/mail-door/cos-door.js';
import { MsgStore, type MessageEnvelope } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

const SENDERS = ['HAND-01', 'HAND-04', 'HAND-13', 'TC', 'BRD', 'UX', 'COS', 'CLAUDE-OP'] as const;
const KINDS = ['info', 'status', 'report', 'request', 'question', 'decision', 'coord'] as const;
const SEED_COUNT = 5;
const MAILS_PER_SEED = 60;
const freshStewardAgeMs = 60_000;
const staleStewardAgeMs = 20 * 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COS-DOOR-ORGAN-5SEED-SCENE',
    title: '5 seeds x 60 mails to OP through real MsgStore with organ table; steward fresh then stale - OP box = Director rows only; lost 0',
    async run(ctx) {
      try {
        const shipped = readCosDoorPolicy();
        assert(shipped !== null, 'expected shipped graphs/policies/cos-door.yaml to parse');
        assert.equal(shipped.seat, 'OP');
        assert.equal(shipped.steward, 'COS');
        assert.equal(shipped.seatReader, 'organ');
        assert.equal(shipped.staleMode, 'first-class');

        const msgDir = join(ctx.universeRoot, `seed-${ctx.seed}`);
        mkdirSync(msgDir, { recursive: true });

        const pick = <T>(xs: readonly T[]): T => xs[Math.floor(ctx.random() * xs.length)]!;
        let totalSent = 0;
        let totalOpRows = 0;
        let totalCosRows = 0;
        let seenCrown = 0;
        let seenFreshP0Urgent = 0;
        let seenStaleP0Director = 0;
        let seenStaleHeld = 0;

        for (let batch = 1; batch <= SEED_COUNT; batch += 1) {
          const base = Date.parse('2026-12-09T03:00:00Z') + (ctx.seed * SEED_COUNT + batch) * 86_400_000;
          let clock = base;
          let stewardAge = freshStewardAgeMs;
          const store = new MsgStore(join(msgDir, `b${batch}.db`), {
            now: () => new Date(clock),
            cosDoor: { policy: shipped, stewardAgeMs: () => stewardAge },
          });
          const sent: Array<{ body: string; from: string; crown: boolean; p0: boolean; stale: boolean }> = [];

          try {
            for (let i = 0; i < MAILS_PER_SEED; i += 1) {
              clock = base + i * 30_000;
              const stale = i >= 30;
              stewardAge = stale ? staleStewardAgeMs : freshStewardAgeMs;
              const from = pick(SENDERS);
              const crown = ctx.random() < 0.08;
              const p0 = !crown && ctx.random() < 0.15;
              const body = `s${ctx.seed}-b${batch} #${i} ${from}`;
              const env: MessageEnvelope = {
                from,
                to: 'OP',
                kind: pick(KINDS),
                body,
                ...(crown ? { crownDirective: `crown-s${ctx.seed}-b${batch}-${i}` } : {}),
                ...(p0 ? { priority: 1 } : {}),
              } as MessageEnvelope;
              store.post(env);
              sent.push({ body, from, crown, p0, stale });
            }

            const rows = store.db.query(
              'SELECT recipient, body, refs_json AS refs FROM msg_messages',
            ).all() as Array<{ recipient: string; body: string; refs: string | null }>;

            let pending = 0;
            try {
              pending = (store.db.query('SELECT COUNT(*) AS n FROM msg_op_digest_pending').get() as { n: number }).n;
            } catch {
              pending = 0;
            }
            assert.equal(pending, 0, 'expected zero parked machine-digest rows in organ mode');

            for (const s of sent) {
              const matches = rows.filter((r) => r.body === s.body || r.body.endsWith(` ${s.body}`));
              assert.equal(matches.length, 1, `expected stored=1 (lost 0, no duplicates) for ${s.body}`);
              const wantRecipient = s.crown || s.from === 'COS' || s.from === 'CLAUDE-OP' || (s.stale && s.p0)
                ? 'OP'
                : 'COS';
              assert.equal(matches[0]!.recipient, wantRecipient, `unexpected recipient for ${s.body}`);
              const refs = matches[0]!.refs ?? '';
              if (s.crown) seenCrown += 1;
              if (wantRecipient === 'OP' && s.stale && s.p0 && !s.crown && s.from !== 'COS' && s.from !== 'CLAUDE-OP') {
                seenStaleP0Director += 1;
              }
              if (wantRecipient === 'COS') {
                assert(refs.includes('"forwarded-from:OP"'), `expected forwarded-from:OP on ${s.body}`);
              }
              if (wantRecipient === 'COS' && !s.stale && s.p0) {
                assert(refs.includes('"door-tier:urgent"'), `expected door-tier:urgent on ${s.body}`);
                seenFreshP0Urgent += 1;
              }
              if (wantRecipient === 'COS' && s.stale) {
                assert(refs.includes('"door-tier:held"'), `expected door-tier:held on ${s.body}`);
                seenStaleHeld += 1;
              }
            }

            const expectedDirectorRows = sent.filter(
              (s) => s.crown || s.from === 'COS' || s.from === 'CLAUDE-OP' || (s.stale && s.p0),
            ).length;
            const opRows = rows.filter((r) => r.recipient === 'OP').length;
            const cosRows = rows.filter((r) => r.recipient === 'COS').length;
            assert.equal(opRows, expectedDirectorRows, 'OP box must contain Director rows only');
            assert.equal(opRows + cosRows, MAILS_PER_SEED, 'lost 0 across OP + COS boxes');

            totalSent += sent.length;
            totalOpRows += opRows;
            totalCosRows += cosRows;
            ctx.recorder.step(`batch-${batch}`, batch);
            ctx.recorder.event('cos-door-organ.batch', { batch, sent: sent.length, opRows, cosRows, lost: 0 });
          } finally {
            store.close();
          }
        }

        assert.equal(totalSent, 300);
        assert.equal(totalOpRows + totalCosRows, 300);
        assert(totalOpRows > 0 && totalCosRows > 0, 'expected non-zero routing into both OP and COS boxes');
        assert(seenCrown > 0, 'expected at least one crown mail routed to OP');
        assert(seenFreshP0Urgent > 0, 'expected at least one fresh p0 mail routed to COS door-tier:urgent');
        assert(seenStaleP0Director > 0, 'expected at least one stale p0 first-class mail routed to OP');
        assert(seenStaleHeld > 0, 'expected at least one stale non-first-class mail held at COS');
        ctx.recorder.event('cos-door-organ.summary', {
          totalSent,
          totalOpRows,
          totalCosRows,
          seenCrown,
          seenFreshP0Urgent,
          seenStaleP0Director,
          seenStaleHeld,
          lost: 0,
        });
        return { ok: true };
      } catch (error) {
        const diff = error instanceof Error ? error.message : String(error);
        ctx.recorder.event('cos-door-organ.regression', { diff });
        return { ok: false, diff };
      }
    },
  },
];
