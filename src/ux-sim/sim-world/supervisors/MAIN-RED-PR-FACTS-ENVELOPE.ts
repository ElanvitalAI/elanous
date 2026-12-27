import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileDeskStore, launchKey, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import {
  makeInputFp,
  prFactsJobInput,
  prFactsJobParams,
  readEnvelopeMain,
  readVerifiedEnvelope,
  writeEnvelope,
  type PrFactsEnvelope,
  type PrFactsInput,
} from '../../../kit/pr-facts/envelope.js';
import { createPrFactsPort } from '../../../kit/pr-facts/port.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

async function proof(ctx: SimWorldScenarioContext) {
  const home = join(ctx.universeRoot, 'home');
  mkdirSync(home, { recursive: true });

  // C1: envelope identity, miss, hit, and every reject reason
  const input: PrFactsInput = {
    pr: 42,
    head: 'a'.repeat(40),
    old: null,
    policyHash: 'd'.repeat(64),
    build: 'b'.repeat(40),
    main: 'c'.repeat(40),
  };
  const roundTrip = prFactsJobInput(prFactsJobParams(input));
  if (!isDeepStrictEqual(roundTrip, input)) {
    return simWorldFailure(`prFactsJobInput(prFactsJobParams(input)) mismatch: ${JSON.stringify(roundTrip)}`);
  }
  const basePolicy = prFactsJobParams(input).policy;
  if (prFactsJobParams({ ...input, build: 'e'.repeat(40) }).policy !== basePolicy) {
    return simWorldFailure('prFactsJobParams policy changed on build movement');
  }
  if (prFactsJobParams({ ...input, main: 'd'.repeat(40) }).policy !== basePolicy) {
    return simWorldFailure('prFactsJobParams policy changed on main movement');
  }
  const buildMiss = readVerifiedEnvelope(home, { ...input, build: 'e'.repeat(40) });
  if (!isDeepStrictEqual(buildMiss, { status: 'miss' })) {
    return simWorldFailure(`expected miss for other build before write, got ${JSON.stringify(buildMiss)}`);
  }
  const initialMiss = readVerifiedEnvelope(home, input);
  if (!isDeepStrictEqual(initialMiss, { status: 'miss' })) {
    return simWorldFailure(`expected initial miss, got ${JSON.stringify(initialMiss)}`);
  }

  const envelope: PrFactsEnvelope = {
    ...input,
    schema: 1,
    kind: 'pr-facts',
    inputFp: makeInputFp(input),
    host: 'worker',
    jobKey: 'pr-facts-key',
    attempt: 1,
    result: { ownChangeOk: true, ownScenes: [], diffScenes: [] },
    reasons: ['Measured the PR diff'],
    at: '2026-12-07T00:00:00Z',
  };
  const path = writeEnvelope(home, envelope);
  const hit = readVerifiedEnvelope(home, input);
  if (!isDeepStrictEqual(hit, { status: 'hit', envelope })) {
    return simWorldFailure(`expected hit after writeEnvelope, got ${JSON.stringify(hit)}`);
  }

  const rejectCases = [
    ['inputFp', { inputFp: 'bad' }],
    ['policyHash', { policyHash: 'bad' }],
    ['build', { build: 'bad' }],
    ['reasons', { reasons: [] }],
    ['result', { result: { ownChangeOk: true, ownScenes: [] } }],
    ['schema', { attempt: 0 }],
  ] as const;
  for (const [why, changes] of rejectCases) {
    writeFileSync(path, JSON.stringify({ ...envelope, ...changes }));
    const actual = readVerifiedEnvelope(home, input);
    if (!isDeepStrictEqual(actual, { status: 'reject', why })) {
      return simWorldFailure(`expected reject:${why}, got ${JSON.stringify(actual)}`);
    }
  }
  writeFileSync(path, '{');
  const unreadable = readVerifiedEnvelope(home, input);
  if (!isDeepStrictEqual(unreadable, { status: 'reject', why: 'unreadable' })) {
    return simWorldFailure(`expected reject:unreadable, got ${JSON.stringify(unreadable)}`);
  }
  ctx.recorder.event('pr-facts.envelope.verify', { pr: input.pr, rejects: rejectCases.length + 1 });
  const testRun = Bun.spawnSync(['bun', 'test', 'src/judge-butler/pr-facts-envelope.test.ts'], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const testOut = `${testRun.stdout.toString()}${testRun.stderr.toString()}`;
  if (testRun.exitCode !== 0 || !/\b1 pass\b/u.test(testOut) || !/\b0 fail\b/u.test(testOut)) {
    return simWorldFailure(
      `expected src/judge-butler/pr-facts-envelope.test.ts to pass (exit 0, 1 pass, 0 fail), got exit=${testRun.exitCode}: ${testOut.trim()}`,
    );
  }
  ctx.recorder.event('pr-facts.envelope.test', { exitCode: testRun.exitCode });

  // E1: unmet inputs + main-independent dedupe + stale local-read via shipped port
  if (prFactsJobInput({ ...prFactsJobParams(input), pr: '0' }) !== null) {
    return simWorldFailure('prFactsJobInput accepted pr=0');
  }
  if (prFactsJobInput({ ...prFactsJobParams(input), policy: '0'.repeat(64) }) !== null) {
    return simWorldFailure('prFactsJobInput accepted tampered policy');
  }

  const deskRoot = join(ctx.universeRoot, 'desk');
  const store = fileDeskStore(deskRoot);
  const kinds = parseJobKinds(readFileSync('graphs/policies/job-kinds.yaml', 'utf8'));
  const portHome = join(ctx.universeRoot, 'port-home');
  let currentMain = 'c'.repeat(40);
  let inputsAvailable = false;
  const logs: Array<{ outcome: string; pr: number }> = [];
  const port = createPrFactsPort({
    home: portHome,
    inputs: () => (inputsAvailable ? { main: currentMain, build: 'b'.repeat(40), policyHash: 'f'.repeat(64) } : null),
    desk: () => ({ store, kinds }),
    by: 'sim-supervisors',
    prefetchMax: 100,
    log: (outcome, row) => logs.push({ outcome, pr: row.pr }),
  });

  if (port(42, 'a'.repeat(40), null, false) !== undefined || store.list().length !== 0) {
    return simWorldFailure('port queued work when inputs() returned null');
  }
  inputsAvailable = true;
  if (port(42, 'not-a-sha', null, false) !== undefined || store.list().length !== 0) {
    return simWorldFailure('port queued work for invalid head sha');
  }

  const headA = 'a'.repeat(40);
  const headB = 'e'.repeat(40);
  port(42, headA, null, false);
  for (const ref of ['d', 'e', 'f']) {
    currentMain = ref.repeat(40);
    port(42, headA, null, false);
  }
  const statusesAfterMainMove = store.list().map(j => j.status);
  if (!isDeepStrictEqual(statusesAfterMainMove, ['queued'])) {
    return simWorldFailure(`main move mutated queued job: ${JSON.stringify(statusesAfterMainMove)}`);
  }

  port(42, headB, null, false);
  port(42, headB, null, false);
  const statusesAfterHeadMove = store.list().map(j => j.status).sort();
  if (!isDeepStrictEqual(statusesAfterHeadMove, ['cancelled', 'queued'])) {
    return simWorldFailure(`head move supersede mismatch: ${JSON.stringify(statusesAfterHeadMove)}`);
  }

  // Stale envelope on older main: recordedMain verifies envelope, port logs stale:local-read and returns undefined
  const oldMain = 'c'.repeat(40);
  const newMain = 'd'.repeat(40);
  const staleInput: PrFactsInput = {
    pr: 43,
    head: headA,
    old: null,
    policyHash: 'f'.repeat(64),
    build: 'b'.repeat(40),
    main: oldMain,
  };
  const kind = kinds.kinds.get('pr-facts')!;
  const params = prFactsJobParams(staleInput);
  const jobKey = launchKey(kind, params);
  const submitted = submit(store, kinds, { kind: 'pr-facts', by: 'sim-worker', params }, Date.now());
  store.withLock(submitted.job.key, () => {
    const cur = store.read(submitted.job.key)!;
    store.write({ ...cur, status: 'done', attempt: 1, host: 'worker', result: { rc: 0 } });
  });
  writeEnvelope(portHome, {
    ...staleInput,
    schema: 1,
    kind: 'pr-facts',
    inputFp: makeInputFp(staleInput),
    host: 'worker',
    jobKey,
    attempt: 1,
    result: { ownChangeOk: true, ownScenes: [], diffScenes: [] },
    reasons: ['Measured on old main'],
    at: '2026-12-07T00:00:00Z',
  });
  if (readEnvelopeMain(portHome, { pr: 43, head: headA, old: null, policyHash: staleInput.policyHash }) !== oldMain) {
    return simWorldFailure('readEnvelopeMain did not return recorded oldMain');
  }
  currentMain = newMain;
  const staleRead = port(43, headA, null, false);
  if (staleRead !== undefined || !logs.some(l => l.pr === 43 && l.outcome === 'stale:local-read')) {
    return simWorldFailure(`expected stale:local-read and undefined, got ${JSON.stringify({ staleRead, logs })}`);
  }

  ctx.recorder.event('pr-facts.port.e1', {
    statusesAfterMainMove,
    statusesAfterHeadMove,
    staleOutcome: logs.filter(l => l.pr === 43).map(l => l.outcome),
  });

  // C1: src/judge-butler/pr-facts-envelope.test.ts passes on a clean checkout with every assertion retained.
  const envelopeTestPath = 'src/judge-butler/pr-facts-envelope.test.ts';
  const envelopeTestSrc = readFileSync(envelopeTestPath, 'utf8');
  for (const requiredToken of [
    'prFactsJobInput(prFactsJobParams(input))',
    'readVerifiedEnvelope',
    "'inputFp'",
    "'policyHash'",
    "'build'",
    "'reasons'",
    "'result'",
    "'schema'",
    "'unreadable'",
  ]) {
    if (!envelopeTestSrc.includes(requiredToken)) {
      return simWorldFailure(`${envelopeTestPath} is missing retained assertion token: ${requiredToken}`);
    }
  }
  const envelopeRun = spawnSync('bun', ['test', envelopeTestPath], { encoding: 'utf8' });
  const envelopeOut = `${envelopeRun.stdout ?? ''}\n${envelopeRun.stderr ?? ''}`;
  if (envelopeRun.status !== 0 || !/\b12 expect\(\) calls\b/.test(envelopeOut) || !/\b0 fail\b/.test(envelopeOut)) {
    return simWorldFailure(`expected ${envelopeTestPath} to pass with 12 expect() calls, got rc=${envelopeRun.status}: ${envelopeOut.slice(0, 400)}`);
  }
  return { ok: true } as const;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAIN-RED-PR-FACTS-ENVELOPE',
    title: 'PR facts envelope verification and main-independent dedupe/stale-read behavior',
    run: proof,
  },
];
