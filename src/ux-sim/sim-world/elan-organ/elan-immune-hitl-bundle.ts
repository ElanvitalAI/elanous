// ELAN-IMMUNE-HITL-BUNDLE — Immune HITL bundle to COS, human answer to hitl-answer memory, and autonomous recurrence closure.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import {
  HITL_BUNDLE_SCHEMA,
  HITL_CASE_DOMAIN,
  answerHitlBundle,
  isAssignmentExcluded,
  readAssignmentExclusions,
  resolveImmuneHitl,
  type AnswerHitlBundleResult,
  type HitlBundleV1,
  type ResolveImmuneHitlResult,
} from '../../../kit/immune/hitl-bundle.js';
import { ledgerPath, readMemory, recordMemory } from '../../../kit/immune/memory-ledger.js';
import type { AntigenSignature } from '../../../kit/immune/types.js';
import { openMsgStoreReadOnly } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const BIN_PATH = resolve(import.meta.dir, '../../../../bin/elanous.mjs');
const NOW = '2026-12-26T00:00:00.000Z';
const ANSWER_AT = '2026-12-26T00:05:00.000Z';
const RECUR_AT = '2026-12-26T00:10:00.000Z';

interface DomainStateSnapshot {
  memoryRaw: string | null;
  casesRaw: string | null;
  exclusionsRaw: string | null;
  allMessages: Array<{ id: number; sender: string; recipient: string; body: string }>;
}

function readOptionalFile(path: string): string | null {
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

function readAllMessages(stateRoot: string): Array<{ id: number; sender: string; recipient: string; body: string }> {
  const dbPath = join(stateRoot, 'msg/messages.db');
  if (!existsSync(dbPath)) return [];
  const store = openMsgStoreReadOnly(dbPath);
  try {
    return store.listAfter(0, 1000).map(m => ({ id: m.id, sender: m.from, recipient: m.to, body: m.body }));
  } finally {
    store.close();
  }
}

function countMessages(stateRoot: string, recipient: string): Array<{ id: number; body: string }> {
  return readAllMessages(stateRoot)
    .filter(m => m.recipient === recipient)
    .map(m => ({ id: m.id, body: m.body }));
}

function snapshotDomainState(stateRoot: string): DomainStateSnapshot {
  return {
    memoryRaw: readOptionalFile(ledgerPath(stateRoot)),
    casesRaw: readOptionalFile(join(stateRoot, 'cases', `${HITL_CASE_DOMAIN}.jsonl`)),
    exclusionsRaw: readOptionalFile(join(stateRoot, 'agents/guardian/immune/assignment-exclusions.json')),
    allMessages: readAllMessages(stateRoot),
  };
}

function isSingleLineReason(reason: unknown): boolean {
  return typeof reason === 'string' && reason.trim().length > 0 && !reason.includes('\n') && !reason.includes('\r');
}

function runImmuneCli<T>(configDir: string, subcmd: 'hitl' | 'hitl-answer', payload: unknown): { exitCode: number; out: T; rawStdout: string; stderr: string } {
  const cleanEnv: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV ?? 'test' };
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('ELANOUS_') && value !== undefined) cleanEnv[key] = value;
  }
  const res = spawnElanousSync(['--config-dir', configDir, 'immune', subcmd], {
    bin: BIN_PATH,
    stateDir: configDir,
    env: cleanEnv,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 30_000,
  });
  const rawStdout = String(res.stdout ?? '').trim();
  const stderr = String(res.stderr ?? '').trim();
  if (!rawStdout) {
    throw new Error(`bin/elanous.mjs --config-dir ${configDir} immune ${subcmd} produced empty stdout (exit=${res.status}, stderr=${stderr})`);
  }
  const out = JSON.parse(rawStdout) as T;
  return { exitCode: res.status ?? 1, out, rawStdout, stderr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-IMMUNE-HITL-BUNDLE',
    title: 'Immune HITL bundle to COS, human answer to hitl-answer memory, and autonomous recurrence closure',
    async run(ctx) {
      const root = join(ctx.universeRoot, `hitl-bundle-s${ctx.seed}`);
      const edgeRoot = join(ctx.universeRoot, `hitl-bundle-edge-s${ctx.seed}`);
      const corruptRoot = join(ctx.universeRoot, `hitl-bundle-corrupt-s${ctx.seed}`);
      mkdirSync(root, { recursive: true });
      mkdirSync(edgeRoot, { recursive: true });
      mkdirSync(corruptRoot, { recursive: true });
      try {
        const sig: AntigenSignature = {
          zone: 'hand',
          antigen: 'login-expired',
          cause: 'oauth-expired',
          target: `hand-worker-${ctx.seed}`,
        };

        // C1.1 & U1: Synthetic login-expiry antigen through tree bin/elanous.mjs --config-dir -> assignment exclusion + 1 hitl-bundle@1 to COS (0 OP).
        const firstCli = runImmuneCli<ResolveImmuneHitlResult>(root, 'hitl', {
          signature: sig,
          reason: 'human-boundary',
          why: 'OAuth login expired on worker hand; requires human re-auth or exclusion decision',
          evidence: [{ observedAt: NOW, door: 'credential-keeper', line: 'oauth token expired 15m ago' }],
          now: NOW,
          incidentId: `login-exp-${ctx.seed}`,
        });
        const first = firstCli.out;
        assert.equal(firstCli.exitCode, 0);
        assert.equal(first.ok, true);
        if (!first.ok || first.status !== 'hitl-routed') {
          return simWorldFailure('c1-not-routed', `Expected hitl-routed, got ${JSON.stringify(first)}`);
        }
        assert.equal(first.bundle.schema, HITL_BUNDLE_SCHEMA);
        assert.equal(first.bundle.route, 'COS');
        assert.equal(first.bundle.key, 'hand:login-expired:oauth-expired');
        assert.equal(first.bundle.evidence.length, 1);
        assert.ok(first.bundle.why.length > 0);
        assert.ok(first.bundle.attempts.some(a => a.action === 'exclude-assignment' && a.target === sig.target));
        assert.ok(Array.isArray(first.bundle.memoryHistory));
        assert.ok(first.bundle.question.prompt.length > 0);
        assert.equal(isAssignmentExcluded(root, sig.target), true);
        assert.equal(first.cosDelivered, 1);
        assert.equal(first.opContacted, 0);

        // Repeated call for the same incident must not deliver a second bundle (idempotency / race guard).
        const repeat = resolveImmuneHitl({
          stateRoot: root,
          signature: sig,
          reason: 'human-boundary',
          why: 'OAuth login expired on worker hand; requires human re-auth or exclusion decision',
          evidence: [{ observedAt: NOW, door: 'credential-keeper', line: 'oauth token expired 15m ago' }],
          now: NOW,
          incidentId: `login-exp-${ctx.seed}`,
        });
        assert.equal(repeat.ok, true);
        if (!repeat.ok || repeat.status !== 'hitl-routed') {
          return simWorldFailure('c1-repeat-unexpected', `Expected hitl-routed on repeat, got ${JSON.stringify(repeat)}`);
        }
        assert.equal(repeat.cosDelivered, 0);
        assert.equal(repeat.opContacted, 0);

        const cosInbox = countMessages(root, 'COS');
        const opInbox = countMessages(root, 'OP');
        assert.equal(cosInbox.length, 1);
        assert.equal(opInbox.length, 0);
        const parsedBundle = JSON.parse(cosInbox[0]!.body) as HitlBundleV1;
        assert.equal(parsedBundle.schema, 'hitl-bundle@1');
        assert.equal(parsedBundle.id, first.bundle.id);

        // C1.2 & U1: Human answer through bin/elanous.mjs --config-dir -> hitl-answer memory row.
        const answerCli = runImmuneCli<AnswerHitlBundleResult>(root, 'hitl-answer', {
          bundleId: first.bundle.id,
          choice: 'keep-excluded',
          actor: 'OP',
          at: ANSWER_AT,
        });
        const answered = answerCli.out;
        assert.equal(answerCli.exitCode, 0);
        assert.equal(answered.ok, true);
        const memRows = readMemory(root);
        const hitlRows = memRows.filter(r => r.kind === 'hitl-answer' && r.key === 'hand:login-expired:oauth-expired');
        assert.equal(hitlRows.length, 1);
        assert.equal(hitlRows[0]!.body.choice, 'keep-excluded');

        // C1.3 & U1: Same signature recurrence through bin/elanous.mjs --config-dir -> closes without human intervention (0 COS, 0 OP).
        const nextTarget = `hand-worker-next-${ctx.seed}`;
        const recurCli = runImmuneCli<ResolveImmuneHitlResult>(root, 'hitl', {
          signature: { ...sig, target: nextTarget },
          reason: 'human-boundary',
          why: 'OAuth login expired again on another hand with the same signature',
          evidence: [{ observedAt: RECUR_AT, door: 'credential-keeper', line: 'oauth token expired again' }],
          now: RECUR_AT,
          incidentId: `login-exp-recur-${ctx.seed}`,
        });
        const recur = recurCli.out;
        assert.equal(recurCli.exitCode, 0);
        assert.equal(recur.ok, true);
        if (!recur.ok || recur.status !== 'closed-without-hitl') {
          return simWorldFailure('c1-recur-not-closed', `Expected closed-without-hitl, got ${JSON.stringify(recur)}`);
        }
        assert.equal(firstCli.exitCode, 0); assert.equal(answerCli.exitCode, 0); assert.equal(recurCli.exitCode, 0); assert.equal(first.bundle.schema, HITL_BUNDLE_SCHEMA); assert.equal(first.bundle.route, 'COS'); assert.equal(recur.status, 'closed-without-hitl');
        assert.equal(recur.cosDelivered, 0); assert.equal(recur.opContacted, 0); assert.equal(countMessages(root, 'COS').length, 1); assert.equal(countMessages(root, 'OP').length, 0); assert.equal(isAssignmentExcluded(root, nextTarget), true); assert.equal(hitlRows.length, 1);

        // E1: Out-of-contract inputs (empty ledger, missing id, empty choice, unauthorized actor) -> single-line refusal reason + 0 changes to ALL domain state.
        const edgeCases: Array<{
          label: string;
          targetRoot: string;
          run: () => { exitCode: number; out: AnswerHitlBundleResult };
        }> = [
          {
            label: 'empty-ledger',
            targetRoot: edgeRoot,
            run: () => runImmuneCli<AnswerHitlBundleResult>(edgeRoot, 'hitl-answer', {
              bundleId: first.bundle.id, choice: 'keep-excluded', actor: 'OP', at: ANSWER_AT,
            }),
          },
          {
            label: 'missing-id',
            targetRoot: root,
            run: () => {
              const out = answerHitlBundle({
                stateRoot: root, bundleId: 'hitl-nonexistent', choice: 'keep-excluded', actor: 'OP', at: ANSWER_AT,
              });
              return { exitCode: out.ok ? 0 : 1, out };
            },
          },
          {
            label: 'empty-choice',
            targetRoot: root,
            run: () => {
              const out = answerHitlBundle({
                stateRoot: root, bundleId: first.bundle.id, choice: '', actor: 'OP', at: ANSWER_AT,
              });
              return { exitCode: out.ok ? 0 : 1, out };
            },
          },
          {
            label: 'unauthorized-actor',
            targetRoot: root,
            run: () => {
              const out = answerHitlBundle({
                stateRoot: root, bundleId: first.bundle.id, choice: 'keep-excluded', actor: 'GUEST', at: ANSWER_AT,
              });
              return { exitCode: out.ok ? 0 : 1, out };
            },
          },
        ];
        const edgeChecks = edgeCases.map(({ label, targetRoot, run: execEdge }) => {
          const before = snapshotDomainState(targetRoot);
          const { exitCode, out } = execEdge();
          const after = snapshotDomainState(targetRoot);
          return {
            label,
            exitCode,
            ok: out.ok,
            singleLineReason: !out.ok && isSingleLineReason(out.reason),
            unchanged: JSON.stringify(after) === JSON.stringify(before),
          };
        });
        assert.equal(edgeChecks.length, 4); assert.ok(edgeChecks.every(c => c.exitCode !== 0 && c.ok === false && c.singleLineReason && c.unchanged));
        assert.equal(readMemory(edgeRoot).length, 0);
        assert.equal(readAssignmentExclusions(edgeRoot).length, 0);

        // Stale answer past maxAnswerAgeMs must not silently close a new recurrence.
        const staleWindow = Math.floor((Date.parse(RECUR_AT) - Date.parse(ANSWER_AT)) / 2);
        const staleRecur = resolveImmuneHitl({
          stateRoot: root,
          signature: { ...sig, target: `hand-worker-stale-${ctx.seed}` },
          reason: 'human-boundary',
          why: 'Stale hitl-answer must route a fresh bundle',
          evidence: [{ observedAt: RECUR_AT, door: 'credential-keeper', line: 'oauth token expired again' }],
          now: RECUR_AT,
          incidentId: `login-exp-stale-${ctx.seed}`,
          maxAnswerAgeMs: staleWindow,
        });
        assert.equal(staleRecur.ok, true);
        assert.equal(staleRecur.status, 'hitl-routed');

        // A later malformed hitl-answer row must not block an earlier valid hitl-answer row.
        recordMemory({ kind: 'hitl-answer', key: 'hand:login-expired:oauth-expired', at: RECUR_AT, body: { choice: '' } }, root);
        const afterMalformed = resolveImmuneHitl({
          stateRoot: root,
          signature: { ...sig, target: `hand-worker-after-malformed-${ctx.seed}` },
          reason: 'human-boundary',
          why: 'Valid earlier hitl-answer still closes recurrence when a malformed row exists',
          evidence: [{ observedAt: RECUR_AT, door: 'credential-keeper', line: 'oauth token expired again' }],
          now: RECUR_AT,
          incidentId: `login-exp-malformed-${ctx.seed}`,
        });
        assert.equal(afterMalformed.ok, true);
        assert.equal(afterMalformed.status, 'closed-without-hitl');

        // Unread/corrupt ledger must refuse with a single-line reason and zero state changes.
        const corruptLedgerFile = ledgerPath(corruptRoot);
        mkdirSync(dirname(corruptLedgerFile), { recursive: true });
        writeFileSync(corruptLedgerFile, '{broken-json\n', 'utf8');
        const corruptBefore = snapshotDomainState(corruptRoot);
        const corruptRes = resolveImmuneHitl({
          stateRoot: corruptRoot,
          signature: sig,
          reason: 'human-boundary',
          why: 'Unreadable memory ledger check',
          evidence: [{ observedAt: NOW, door: 'credential-keeper', line: 'oauth token expired' }],
          now: NOW,
        });
        const corruptAfter = snapshotDomainState(corruptRoot);
        assert.equal(corruptRes.ok, false);
        assert.equal(corruptRes.status, 'refused');
        assert.equal(corruptRes.cosDelivered, 0);
        assert.ok(!corruptRes.ok && isSingleLineReason(corruptRes.reason));
        assert.deepEqual(corruptAfter, corruptBefore);

        ctx.recorder.event('elan-immune-hitl-bundle', {
          bundleId: first.bundle.id,
          cosCount: cosInbox.length,
          opCount: opInbox.length,
          hitlAnswerCount: hitlRows.length,
          recurStatus: recur.status,
          edgeCasesVerified: edgeChecks.length,
        });
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(edgeRoot, { recursive: true, force: true });
        rmSync(corruptRoot, { recursive: true, force: true });
      }
    },
  },
];
