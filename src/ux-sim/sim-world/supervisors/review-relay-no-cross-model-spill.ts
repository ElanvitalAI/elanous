import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { placedReviewBrain, reviewBrainRequest, REVIEW_BRAIN_ENV, withPlacedBrainAccount } from '../../../agent-substrate/review-brain-placement.js';
import { renderReview, reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { runSelfReviewCliCommand, selfReviewJsonLine } from '../../../agent-substrate/self-review-cli.js';
import { EX_TEMPFAIL, loadReviewPlacementPolicy, placeSelfReview } from '../../../agent-substrate/review-placement.js';
import { fileReviewLedgerStore } from '../../../kit/stage-ledger/review.js';
import type { LLMProvider } from '../../../llm/types.js';
import { RelayAdmission, type AdmitResult } from '../../../llm/brain-relay/admission.js';
import { makeHqRelayProvider, RelayFailure } from '../../../llm/brain-relay/client.js';
import { loadRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { BRAIN_RELAY_PATH, makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'REVIEW-RELAY-NO-CROSS-MODEL-SPILL';
const url = 'http://host-a';
const token = 'relay-fixture';
const messages = [{ role: 'user', content: 'Review the diff' }] as const;

function relayFixture() {
  const { policy, errors } = loadRelayPolicy(fileURLToPath(new URL('../../../../graphs/policies/llm/mix.yaml', import.meta.url)));
  if (errors.length) throw new Error(errors.join(' · '));

  const now = () => 0;
  const admission = new RelayAdmission(policy, { now });
  const audit: RelayAuditRow[] = [];
  const providerCalls: string[] = [];
  const relay = makeBrainRelayHandler({
    policy: () => policy, admission, now, token: () => token, tailnetPeer: () => '100.64.0.7',
    refOf: backend => policy.backends[backend] ? { ref: policy.backends[backend].route, provider: backend } : null,
    provider: (ref, provider): LLMProvider => ({
      name: provider, defaultModel: ref, available: () => true,
      async *chat() { throw new Error('Expected streamChat'); },
      async *streamChat() {
        providerCalls.push(ref);
        yield { type: 'text', delta: 'fixture verdict' };
        yield { type: 'finish', reason: 'stop' };
      },
    }),
    endSession: () => 0, record: row => audit.push(row),
  });
  const fetchRelay = (async (input: string | URL | Request, init?: RequestInit) => relay.handle(new Request(input, init))) as typeof fetch;
  const holdAgy = async () => {
    const slots = admission.snapshot().find(row => row.backend === 'agy')!.max;
    const leases: Extract<AdmitResult, { ok: true }>[] = [];
    for (let index = 0; index < slots; index++) {
      const lease = await admission.admit('agy', `holder-${index}`, undefined, { queue: false });
      if (!lease.ok) throw new Error(lease.detail);
      leases.push(lease);
    }
    return () => leases.forEach(lease => lease.release());
  };
  const request = (capsule: string) => fetchRelay(new URL(BRAIN_RELAY_PATH, url), {
    method: 'POST', headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ capsule, backend: 'agy', messages }),
  });
  const client = (backend: string) => makeHqRelayProvider(backend, { fetch: fetchRelay, token: () => token, log: () => {} });
  const reviewTurn = () => withPlacedBrainAccount({ reviewer: 'gemini-acp', account: 'hq-relay', relay: { backend: 'agy', url } }, async () => {
    const provider = client('agy');
    let respondedModel: string | null = null;
    try {
      for await (const _ of provider.streamChat!([...messages], {
        onResolvedProvider: (_provider, model) => { respondedModel = model; },
      })) { /* drain the turn */ }
      return { respondedModel, failureReason: null };
    } catch (error) {
      if (!(error instanceof RelayFailure)) throw error;
      return { respondedModel, failureReason: error.message };
    }
  });
  return { admission, audit, providerCalls, holdAgy, request, reviewTurn, now, client };
}

async function placement(relay: ReturnType<typeof relayFixture>) {
  const pr = '46023';
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'test' };
  const { brain, refusal } = reviewBrainRequest(Number(pr), { acp: true, acpBackend: 'agy' }, env);
  if (!brain || brain.reviewer !== 'gemini-acp') throw new Error(refusal ?? 'Expected Gemini review placement');
  const logs: Array<{ event: string; data: Record<string, unknown> }> = [];
  const failures: string[] = [];
  let result: Record<string, unknown> | undefined;
  let dispatches = 0;
  let reviewerFailures = 0;
  const root = mkdtempSync(join(tmpdir(), 'review-relay-'));
  const previousState = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    const rc = await placeSelfReview({ localHost: 'host-a', reviewArgv: [pr, '--json'], prArgs: [pr],
      env, policy: loadReviewPlacementPolicy(), brain, takeResults: () => {} }, {
      hosts: () => ({ localCap: 0, hosts: [{ host: 'host-b', cap: 1, load1: 0, ncpu: 1 }] }),
      relayFor: () => () => ({ backend: 'agy', url }),
      ssh: async (_host, command, options) => {
        if (!options.reviewOutput) return { rc: 0 };
        dispatches++;
        const raw = new RegExp(`${REVIEW_BRAIN_ENV}='([^']+)'`, 'u').exec(command)?.[1];
        const placedBrain = placedReviewBrain({ ...env, [REVIEW_BRAIN_ENV]: raw });
        if (!placedBrain?.relay) throw new Error('SSH dispatch omitted the placed relay brain');
        const outcome = await withPlacedBrainAccount(placedBrain, () => runSelfReviewCliCommand([pr], {
          json: true, placedBrain, noContextPack: true, intent: 'Review the fixture diff',
        }, {
          gh: args => {
            if ((args[0] === 'pr' && args[1] === 'diff') || (args[0] === 'api' && args[1]?.includes('/compare/'))) {
              return { status: 0, stdout: 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n', stderr: '' };
            }
            if (args[0] !== 'pr' || args[1] !== 'view') throw new Error(`Unexpected gh command: ${args.join(' ')}`);
            const facts = {
              title: 'Fixture PR', body: '', headRefOid: 'a'.repeat(40), baseRefOid: 'b'.repeat(40),
              headRefName: 'fixture', baseRefName: 'main', url: `https://github.com/example/review/pull/${pr}`,
            };
            const fields = args[args.indexOf('--json') + 1]?.split(',') ?? [];
            return { status: 0, stdout: JSON.stringify(Object.fromEntries(Object.entries(facts).filter(([key]) => fields.includes(key)))), stderr: '' };
          },
          reviewPullRequest, renderReview,
          makeApiLlm: (model, options) => async prompt => {
            if (!model.startsWith('hq:')) throw new Error(`Unexpected review route: ${model}`);
            const provider = relay.client(model.slice('hq:'.length));
            let text = '';
            for await (const chunk of provider.streamChat!([{ role: 'user', content: prompt }], {
              onResolvedProvider: options?.onResolved,
            })) {
              if (chunk.type === 'text') text += chunk.delta;
            }
            return text;
          },
          makeAcpLlm: () => { throw new Error('Expected HQ relay instead of local ACP'); },
          registerSink: async () => {}, info: () => {}, error: () => {}, print: () => {},
          now: relay.now, envModel: () => undefined,
          log: (event, data) => logs.push({ event, data: { ...data } }),
          lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
        }));
        result = outcome.results[0];
        return { rc: outcome.failed ? 1 : 0, stdout: Buffer.from(selfReviewJsonLine(outcome.results)) };
      },
      recordRetryFailure: () => { reviewerFailures++; }, localFiles: () => null, takeFiles: () => {},
      overCapAllow: () => null, seedOutbox: () => null, mergeOutbox: async () => ({ appended: {}, jud: [] }),
      callId: () => ID, sleep: async () => false, now: relay.now, log: (event, data) => logs.push({ event, data }),
      fail: message => failures.push(message),
    });
    const ledger = fileReviewLedgerStore(root).read();
    if (!ledger.ok) throw new Error(ledger.error);
    const rows = ledger.rows.filter(row => row.phase === 'result');
    return { rc, result, rows, dispatches, reviewerFailures, retryWait: logs.find(row => row.event === 'relay-retry-wait')?.data, failures };
  } finally {
    if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousState;
    rmSync(root, { recursive: true, force: true });
  }
}

function isDeferred(placed: Awaited<ReturnType<typeof placement>>, code: string) {
  const { result, rows } = placed;
  return placed.rc === EX_TEMPFAIL && placed.dispatches === 1 && placed.reviewerFailures === 0
    && placed.retryWait?.relayCode === code
    && result?.reviewed === false && result.refusal === 'review-relay-unavailable'
    && result.relayCode === code && result.retryable === true && result.invalidReason === undefined
    && rows.length === 1 && rows[0]?.outcome === 'refused' && rows[0].meta?.reviewer === 'gemini-acp'
    && rows[0].meta?.refused === 'review-relay-unavailable' && rows[0].meta?.failed === false;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: `${ID}-SUPERVISORS`,
  title: 'An agy review waits for retry while the Terra relay route is free',
  async run({ recorder }) {
    const relay = relayFixture();
    const release = await relay.holdAgy();
    try {
      const placed = await placement(relay);
      const observed = { placed, providerCalls: relay.providerCalls, audit: relay.audit };
      recorder.event('review-relay-retry-wait', observed);
      return isDeferred(placed, 'saturated') && relay.providerCalls.length === 0
        && relay.audit.length === 1 && relay.audit[0]?.outcome === 'refused' && relay.audit[0].backend === 'agy'
        ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    } finally { release(); }
  },
}, {
  id: `${ID}-EDGES`,
  title: 'Hand and harness turns can spill, an available review uses agy, and cooldown defers review',
  async run({ recorder }) {
    const relay = relayFixture();
    const release = await relay.holdAgy();
    try {
      for (const capsule of ['hand-mission:host-a', 'child-harness:host-a']) {
        await (await relay.request(capsule)).text();
      }
    } finally { release(); }

    const free = await relay.reviewTurn();
    relay.admission.coolDown('agy', 'fixture cooldown');
    const placed = await placement(relay);
    const observed = { free, placed, providerCalls: relay.providerCalls, audit: relay.audit };
    recorder.event('review-relay-edges', observed);
    return relay.providerCalls.join() === 'terra,terra,relay.agy' && free.respondedModel === 'relay.agy'
      && isDeferred(placed, 'cooling-down')
      ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
  },
}, {
  id: `${ID}-EVENT`,
  title: 'The relay server refuses a review with a retryable saturation response',
  async run({ recorder }) {
    const relay = relayFixture();
    const release = await relay.holdAgy();
    try {
      const response = await relay.request('review:host-a');
      const body = await response.json().catch(() => null);
      const observed = { status: response.status, body, providerCalls: relay.providerCalls, audit: relay.audit };
      recorder.event('relay-admission-refused', observed);
      return response.status === 429 && body?.error?.code === 'saturated' && body.error.retryable === true
        && relay.providerCalls.length === 0 && relay.audit.length === 1 && relay.audit[0]?.outcome === 'refused'
        && relay.audit[0].backend === 'agy'
        ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    } finally { release(); }
  },
}];
