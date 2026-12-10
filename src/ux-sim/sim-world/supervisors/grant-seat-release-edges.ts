// supervisors/GRANT-SEAT-RELEASE-EDGES — Proof scenario covering:
// C1 + U1: injected config write failure + disable failure -> visible failure kept in Settings -> retry releases seat & disables key;
//          unsupported benefit kind -> refused & released (or kept in Settings on release failure until Remove).
// E1: undoClassLlm foreign notOwner is not reported as removed by `eln grant release`, and a second class key stays listed until released.
// E2: a pending mint past its grace is subtracted from spent before a new key is issued; a hash-only key whose disable failed is retried by the next sync.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appliedBenefits, redeemWithBenefits, removeBenefit } from '../../../../apps/desktop/src/credit-redeem/code-benefits.js';
import { grantSeatsFile } from '../../../../apps/desktop/src/credit-redeem/grant-screen.js';
import { releaseClassSeat } from '../../../kit/compute-grant/cli.js';
import { readSeats } from '../../../kit/compute-grant/client.js';
import { codexConfigPath, codexEnvPath, type CodexSetupDeps } from '../../../kit/compute-grant/codex-setup.js';
import { issueSeatKey, LlmKeyError, syncGrantKeys, type LlmKeysClient, type ProviderKeyInfo } from '../../../kit/compute-grant/llm-keys.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const ID = 'GRANT-SEAT-RELEASE-EDGES';
const RELAY = 'http://relay.test';

interface MockKey extends ProviderKeyInfo {
  key: string;
}

function makeMockProvider(nowMs: () => number) {
  const keys: MockKey[] = [];
  let seq = 0;
  let disableFails = false;
  let loseNextCreate = false;
  let hidePendingInList = false;

  const client: LlmKeysClient = {
    async create(k) {
      seq++;
      const hash = `h-sim-${seq}`;
      const key = `sk-sim-${seq}-keymaterial`;
      if (hidePendingInList) throw new LlmKeyError('socket hang up', false);
      keys.push({ hash, name: k.name, disabled: false, limitUsd: k.limitUsd, usageUsd: 0, expiresAt: k.expiresAt, key });
      if (loseNextCreate) {
        loseNextCreate = false;
        throw new LlmKeyError('socket hang up', false);
      }
      return { hash, key };
    },
    async list() {
      return keys.map(({ key: _k, ...rest }) => ({ ...rest }));
    },
    async get(hash) {
      const k = keys.find((x) => x.hash === hash);
      if (!k) return null;
      const { key: _k, ...rest } = k;
      return { ...rest };
    },
    async disable(hash) {
      if (disableFails) throw new Error('provider busy');
      const k = keys.find((x) => x.hash === hash);
      if (k && nowMs() >= 0) k.disabled = true;
    },
    async enable(hash) {
      const k = keys.find((x) => x.hash === hash);
      if (k) k.disabled = false;
    },
  };

  return {
    client,
    keys,
    setDisableFails(v: boolean) { disableFails = v; },
    setLoseNextCreate(v: boolean) { loseNextCreate = v; },
    setHidePendingInList(v: boolean) { hidePendingInList = v; },
  };
}

async function run({ recorder }: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), 'grant-edges-'));
  try {
    const policy = loadGrantPolicy();
    const providerId = Object.keys(policy.llmKeys)[0]!;
    const spec = policy.llmKeys[providerId]!;
    let clockMs = Date.UTC(2027, 0, 4, 1, 0, 0);
    const store = new GrantStore(':memory:', () => new Date(clockMs));
    const mock = makeMockProvider(() => clockMs);
    const relay = makeGrantRelay({
      store,
      policy: () => policy,
      adapters: {},
      keyFor: async () => null,
      peer: () => '127.0.0.1',
      record: () => {},
      llmKeysFor: async () => mock.client,
      now: () => clockMs,
    });
    const relayFetch = (u: string | URL | Request, i?: RequestInit) => relay.handle(new Request(u, i));
    const expiresAt = new Date(clockMs + 14 * 3600_000).toISOString();

    // 1) C1 + U1: Inject config write failure AND disable failure during redeem -> retry releases seat & disables key
    const g1 = store.createGrant({
      label: 'Class One',
      provider: providerId,
      secretRef: spec.managementSecret,
      budgetMicros: 6_000_000,
      perSeatMicros: 2_000_000,
      expiresAt,
      allow: ['llm-key'],
      runsPerHour: 0,
      concurrent: 0,
    });
    const code1 = store.share(g1.id, 1, null).code;
    const userData1 = join(root, 'u1');
    const home1 = join(root, 'home1');
    mkdirSync(join(home1, '.codex'), { recursive: true });
    const origCfg = 'model = "baseline-model"\n';
    writeFileSync(codexConfigPath(home1), origCfg);
    const codex1: CodexSetupDeps = { home: home1, platform: process.platform, env: {}, protect: () => undefined };
    const cfgBlocker = `${codexConfigPath(home1)}.${process.pid}.eln-tmp`;
    mkdirSync(cfgBlocker);
    mock.setDisableFails(true);

    const failRedeem = await redeemWithBenefits(`${RELAY}/g/${code1}`, {
      userDataDir: userData1,
      install: 'install-u1-0001',
      ctx: { codex: codex1 },
      locale: 'en',
      fetch: relayFetch,
    });
    rmSync(cfgBlocker, { recursive: true, force: true });
    const seatRowAfterFail = store.seats(g1.id)[0];
    const listedAfterFail = appliedBenefits(userData1);
    const keyAfterFail = mock.keys[0];
    if (
      failRedeem.ok
      || !failRedeem.message.includes('could not be handed back')
      || readFileSync(codexConfigPath(home1), 'utf8') !== origCfg
      || existsSync(codexEnvPath(home1))
      || listedAfterFail.length !== 1
      || !seatRowAfterFail?.revoked_at
      || seatRowAfterFail?.released_at
      || keyAfterFail?.disabled !== false
    ) {
      return { ok: false, reason: 'u1-initial-failure-state-wrong', diff: JSON.stringify({ failRedeem, listedAfterFail, seatRowAfterFail, keyAfterFail }) };
    }

    mock.setDisableFails(false);
    const retryRemove = await removeBenefit(userData1, g1.id, { codex: codex1 }, relayFetch);
    const listedAfterRetry = appliedBenefits(userData1);
    if (!retryRemove.ok || !retryRemove.released || listedAfterRetry.length !== 0 || store.seatsUsed(code1) !== 0 || !mock.keys[0]?.disabled) {
      return { ok: false, reason: 'u1-retry-did-not-release-and-disable', diff: JSON.stringify({ retryRemove, listedAfterRetry, used: store.seatsUsed(code1), key: mock.keys[0] }) };
    }
    recorder.event('u1-config-and-disable-recovery', { released: retryRemove.released, seatsUsed: store.seatsUsed(code1), keyDisabled: mock.keys[0]?.disabled });

    // 2) C1b: Unsupported benefit kind + release disable failure -> visible in Settings -> Remove works
    const codeUnsupported = store.share(g1.id, 1, null).code;
    const unsupportedFetch = async (u: string | URL | Request, i?: RequestInit) => {
      const res = await relayFetch(u, i);
      if (!String(u).endsWith('/v1/grant/redeem')) return res;
      const body = await res.json() as Record<string, any>;
      return Response.json({ ...body, benefit: { ...body.benefit, kind: 'workspace-join' } }, { status: res.status });
    };
    mock.setDisableFails(true);
    const unsupRes = await redeemWithBenefits(`${RELAY}/g/${codeUnsupported}`, {
      userDataDir: userData1,
      install: 'install-unsup-001',
      ctx: { codex: codex1 },
      locale: 'en',
      fetch: unsupportedFetch,
    });
    const unsupListed = appliedBenefits(userData1);
    if (unsupRes.ok || unsupListed.length !== 1 || unsupListed[0]!.kind !== 'workspace-join') {
      return { ok: false, reason: 'c1-unsupported-not-kept-for-settings', diff: JSON.stringify({ unsupRes, unsupListed }) };
    }
    mock.setDisableFails(false);
    const unsupRemoved = await removeBenefit(userData1, g1.id, { codex: codex1 }, unsupportedFetch);
    if (!unsupRemoved.ok || !unsupRemoved.released || appliedBenefits(userData1).length !== 0 || store.seatsUsed(codeUnsupported) !== 0) {
      return { ok: false, reason: 'c1-unsupported-remove-failed', diff: JSON.stringify({ unsupRemoved, remaining: appliedBenefits(userData1), used: store.seatsUsed(codeUnsupported) }) };
    }
    recorder.event('c1-unsupported-release', { usedAfterRemove: store.seatsUsed(codeUnsupported), listAfterRemove: appliedBenefits(userData1).length });

    // 3) E1: Foreign owner (notOwner) not reported as removed by `eln grant release` + second class key stays listed until released
    const gA = store.createGrant({ label: 'Class A', provider: providerId, secretRef: spec.managementSecret, budgetMicros: 4_000_000, perSeatMicros: 2_000_000, expiresAt, allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
    const gB = store.createGrant({ label: 'Class B', provider: providerId, secretRef: spec.managementSecret, budgetMicros: 4_000_000, perSeatMicros: 2_000_000, expiresAt, allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
    const codeA = store.share(gA.id, 1, null).code;
    const codeB = store.share(gB.id, 1, null).code;
    const userData2 = join(root, 'u2');
    const home2 = join(root, 'home2');
    mkdirSync(join(home2, '.codex'), { recursive: true });
    writeFileSync(codexConfigPath(home2), origCfg);
    const codex2: CodexSetupDeps = { home: home2, platform: process.platform, env: {}, protect: () => undefined };
    const rA = await redeemWithBenefits(`${RELAY}/g/${codeA}`, { userDataDir: userData2, install: 'install-two-001', ctx: { codex: codex2 }, locale: 'en', fetch: relayFetch });
    const rB = await redeemWithBenefits(`${RELAY}/g/${codeB}`, { userDataDir: userData2, install: 'install-two-001', ctx: { codex: codex2 }, locale: 'en', fetch: relayFetch });
    if (!rA.ok || !rB.ok || appliedBenefits(userData2).length !== 2) {
      return { ok: false, reason: 'e1-two-class-keys-setup-failed', diff: JSON.stringify({ rA, rB, list: appliedBenefits(userData2) }) };
    }
    const cliLinesA: string[] = [];
    const relA = await releaseClassSeat({
      seatsPath: grantSeatsFile(userData2),
      codexDeps: codex2,
      fetch: relayFetch,
      out: (line) => cliLinesA.push(line),
    });
    const listAfterA = appliedBenefits(userData2);
    const envAfterA = readFileSync(codexEnvPath(home2), 'utf8');
    if (
      !relA.ok
      || !relA.notOwner
      || cliLinesA.join('\n').includes('removed')
      || listAfterA.length !== 1
      || listAfterA[0]!.grant !== gB.id
      || !envAfterA.includes(spec.codex.envKey)
    ) {
      return { ok: false, reason: 'e1-foreign-owner-or-second-key-wrong', diff: JSON.stringify({ relA, cliLinesA, listAfterA }) };
    }
    const cliLinesB: string[] = [];
    const relB = await releaseClassSeat({
      seatsPath: grantSeatsFile(userData2),
      codexDeps: codex2,
      fetch: relayFetch,
      out: (line) => cliLinesB.push(line),
    });
    if (!relB.ok || relB.notOwner || readSeats(grantSeatsFile(userData2)).length !== 0 || readFileSync(codexConfigPath(home2), 'utf8') !== origCfg || existsSync(codexEnvPath(home2))) {
      return { ok: false, reason: 'e1-second-key-release-failed', diff: JSON.stringify({ relB, cliLinesB, remaining: readSeats(grantSeatsFile(userData2)) }) };
    }
    recorder.event('e1-foreign-owner-and-second-key', { cliLinesA, cliLinesB, remainingAfterB: appliedBenefits(userData2).length });

    // 4) E2: Pending mint past grace subtracted from spent + hash-only key disable failure retried by next sync
    const g2 = store.createGrant({ label: 'Sync Retry Grant', provider: providerId, secretRef: spec.managementSecret, budgetMicros: 6_000_000, perSeatMicros: 2_000_000, expiresAt, allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
    const partialSeat = store.sheetSeat(g2.id, 'pending-partial');
    const pendingResv = store.reserveKey(g2.id, partialSeat.id, 800_000, expiresAt, 'class', 50, { pendingGraceMs: spec.pendingMintGraceMs });
    if (!pendingResv.ok) return { ok: false, reason: 'e2-reserve-failed', diff: JSON.stringify(pendingResv) };
    clockMs += spec.pendingMintGraceMs + 5_000;
    const issuedAfterGrace = await issueSeatKey(store, mock.client, spec, g2, partialSeat, { now: () => clockMs });
    if (!issuedAfterGrace.ok || issuedAfterGrace.issued.limitMicros !== 1_200_000) {
      return { ok: false, reason: 'e2-pending-mint-not-subtracted-from-spent', diff: JSON.stringify(issuedAfterGrace) };
    }

    const hashSeat = store.sheetSeat(g2.id, 'hash-only-retry');
    mock.setDisableFails(true);
    mock.setLoseNextCreate(true);
    const lostRes = await issueSeatKey(store, mock.client, spec, g2, hashSeat, { now: () => clockMs });
    const lostRow = store.keys(g2.id, { seatId: hashSeat.id })[0];
    if (lostRes.ok || !lostRow?.provider_hash || lostRow.key_sha256 !== '' || lostRow.disabled_at !== null) {
      return { ok: false, reason: 'e2-hash-only-adoption-failed', diff: JSON.stringify({ lostRes, lostRow }) };
    }
    const syncStillBlocked = await syncGrantKeys(store, mock.client, g2.id, clockMs + 30_000);
    if (syncStillBlocked.unresolved < 1 || store.key(lostRow.id)?.disabled_at !== null) {
      return { ok: false, reason: 'e2-blocked-sync-wrong', diff: JSON.stringify(syncStillBlocked) };
    }
    mock.setDisableFails(false);
    const syncRetried = await syncGrantKeys(store, mock.client, g2.id, clockMs + 60_000);
    const lostAfterSync = store.key(lostRow.id);
    const providerKeyAfterSync = mock.keys.find((k) => k.hash === lostRow.provider_hash);
    if (syncRetried.disabled !== 1 || !lostAfterSync?.disabled_at || !providerKeyAfterSync?.disabled) {
      return { ok: false, reason: 'e2-hash-only-retry-did-not-disable', diff: JSON.stringify({ syncRetried, lostAfterSync, providerKeyAfterSync }) };
    }
    recorder.event('e2-pending-and-hash-retry', {
      limitAfterGraceMicros: issuedAfterGrace.issued.limitMicros,
      hashKeyDisabledAfterSync: providerKeyAfterSync.disabled,
    });

    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Grant seat release, foreign owner undo, pending grace spend, and hash-only key sync retry edges',
  run,
}];
