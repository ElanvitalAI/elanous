// REVIEW-NO-HARDCODED-REVIEWERS — policy/catalog routing proof.
// The only synthetic input is the policy/catalog edit and the PR event.  All decisions
// below enter the same policy, placement, lane, catalog, and response-validation doors
// used by the shipped review path; no provider, login, or network is opened.
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { routedReviewInvalid, selfReviewArgsFor } from '../../../llm-route/route-cli.js';
import { catalogModelId, catalogRouteModelId, loadLlmCatalog, catalogRoute } from '../../../kit/resource-facts/llm-catalog.js';
import { llmPackDir, llmPackView, resetLlmPackCache } from '../../../kit/resource-facts/llm-pack.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import {
  decideReviewer,
  parseReviewMixPolicy,
  reviewerLane,
  reviewerModel,
  reviewChannels,
  reviewersOf,
  type ReviewMixPolicy,
} from '../../../kit/review-mix/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REVIEWERS = ['terra', 'claude-acp', 'gemini-acp', 'agy-claude', 'grok'] as const;
const PR = 47141;
const EXPECTED_BASE_REVIEWER = 'agy-claude';
const EXPECTED_ADDED_MODEL = 'claude-scene-9';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const object = (value: unknown): Record<string, any> => value as Record<string, any>;

function fail(label: string, observed: unknown, expected: unknown) {
  return simWorldFailure(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`, label);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-NO-HARDCODED-REVIEWERS',
  title: 'Review routing follows policy and catalog without hardcoded reviewers',
  async run(ctx) {
    const saved = {
      policyDir: process.env.LLM_POLICY_PACK_DIR,
      catalogFile: process.env.LLM_CATALOG_FILE,
      stateDir: process.env.ELANOUS_STATE_DIR,
    };
    const scratch = join(ctx.universeRoot, 'review-policy');
    try {
      // C1: the shipped policy is the independent source of the reviewer set and the
      // decision is sticky.  These literals are the row expectation, not product logic.
      const shipped = loadLlmPackPolicy();
      const keys = reviewersOf(shipped);
      if (JSON.stringify(keys) !== JSON.stringify(REVIEWERS)) return fail('C1 reviewer rows', keys, REVIEWERS);
      const first = decideReviewer({ pr: PR, policy: shipped, signals: null });
      const again = decideReviewer({ pr: PR, policy: shipped, signals: null });
      if (first.reviewer !== EXPECTED_BASE_REVIEWER || again.reviewer !== EXPECTED_BASE_REVIEWER || first.fingerprint !== again.fingerprint) {
        return fail('C1 unchanged policy keeps the same PR decision', { first: first.reviewer, again: again.reviewer, same: first.fingerprint === again.fingerprint }, { reviewer: EXPECTED_BASE_REVIEWER, same: true });
      }
      for (const reviewer of REVIEWERS) {
        const row = shipped.reviewers[reviewer]!;
        const channels = reviewChannels(reviewer, PR, shipped);
        if (!channels.length || !channels.every(channel => row.channels.includes(channel))) return fail(`C1 ${reviewer} channels`, channels, row.channels);
        const model = reviewerModel(reviewer, shipped);
        const lane = reviewerLane(reviewer, shipped, channels[0]);
        if ((lane.acp ? lane.acpModel : lane.model) !== model) return fail(`C1 ${reviewer} model lane`, lane, { model });
      }
      // E1: changing only a policy row changes its lane.  The implementation is not
      // edited and the expected values are the policy vocabulary: ACP + codex.
      const e1Doc = clone(llmPackView('review-mix'));
      const e1Row = object(e1Doc.reviewers).terra;
      e1Row.native_provider = undefined;
      e1Row.channels = ['acp'];
      const e1 = parseReviewMixPolicy(e1Doc);
      if (e1.reviewers.terra!.channels.join(',') !== 'acp') return fail('E1 policy-only channel', e1.reviewers.terra!.channels, ['acp']);
      const e1Lane = reviewerLane('terra', e1, 'acp');
      if (!e1Lane.acp || e1Lane.acpBackend !== 'codex') return fail('E1 policy-only ACP lane', e1Lane, { acp: true, acpBackend: 'codex' });

      // C1 also checks the shipped route entry: the policy row, not a reviewer-name
      // branch, chooses ACP arguments for an ACP-only engine.
      const routeArgs = selfReviewArgsFor({ engine: 'agy-claude-acp', model: 'catalog-model', provider: 'agy', accounts: ['sim'], cost: 'subscription' });
      if (routeArgs.join(' ') !== '--acp --acp-backend agy --acp-model catalog-model') return fail('C1 shipped route entry', routeArgs, ['--acp', '--acp-backend', 'agy', '--acp-model', 'catalog-model']);

      // E2: a catalog-only subscription route is a candidate for the policy row,
      // and the real response validator accepts that family but refuses a different
      // family and an unreported response.
      cpSync(llmPackDir(), scratch, { recursive: true });
      const catalogFile = join(scratch, 'catalog.yaml');
      const catalogDoc = object(parse(readFileSync(catalogFile, 'utf8')));
      const claude = catalogDoc.models[catalogModelId('claude.flagship')];
      claude.routes.push({ name: 'scene-review-route', provider: 'claude', channel: 'acp', billing: 'subscription', model_id: EXPECTED_ADDED_MODEL });
      writeFileSync(catalogFile, stringify(catalogDoc));
      const catalog = loadLlmCatalog(catalogFile);
      const addedRoute = catalogRoute('scene-review-route', catalog);
      if (addedRoute.billing !== 'subscription' || addedRoute.modelId !== EXPECTED_ADDED_MODEL) {
        return fail('E2 catalog subscription candidate', addedRoute, { billing: 'subscription', modelId: EXPECTED_ADDED_MODEL });
      }
      const e2Doc = clone(llmPackView('review-mix'));
      const e2Reviewers = object(e2Doc.reviewers);
      e2Reviewers['scene-reviewer'] = { engine: 'scene-review-engine', acp_backend: 'scene-backend', channels: ['acp'] };
      const e2Independence = object(e2Doc.independence);
      object(e2Independence.reviewer_family)['scene-reviewer'] = 'claude';
      const e2 = parseReviewMixPolicy(e2Doc);
      const e2Model = reviewerModel('scene-reviewer', e2, { 'scene-review-route': { engine: 'scene-review-engine', model: addedRoute.modelId } });
      const e2Lane = reviewerLane('scene-reviewer', e2, 'acp', { 'scene-review-route': { engine: 'scene-review-engine', model: addedRoute.modelId } });
      if (e2Model !== EXPECTED_ADDED_MODEL || e2Lane.acpModel !== EXPECTED_ADDED_MODEL) return fail('E2 catalog model reaches lane', e2Lane, { acpModel: EXPECTED_ADDED_MODEL });
      const route = { engine: 'claude-acp', model: EXPECTED_ADDED_MODEL, provider: 'claude', accounts: ['sim'], cost: 'subscription' as const };
      if (routedReviewInvalid(route, { respondedModel: EXPECTED_ADDED_MODEL }) !== null
        || !routedReviewInvalid(route, { respondedModel: catalogRouteModelId('or-glm') })
        || !routedReviewInvalid(route, {})?.includes('unknown')) {
        return fail('E2 response validation', { good: routedReviewInvalid(route, { respondedModel: EXPECTED_ADDED_MODEL }), bad: routedReviewInvalid(route, { respondedModel: catalogRouteModelId('or-glm') }), empty: routedReviewInvalid(route, {}) }, 'good accepted; wrong and empty refused');
      }

      // E3: a native provider is a subscription provider only when the policy parser
      // recognizes it.  An invalid provider is rejected before a lane is built.
      const e3Doc = clone(llmPackView('review-mix'));
      object(e3Doc.reviewers).terra.native_provider = 'not-a-subscription-provider';
      let e3Error = '';
      try { parseReviewMixPolicy(e3Doc); } catch (error) { e3Error = String(error); }
      if (!e3Error.includes('native_provider')) return fail('E3 invalid native provider', e3Error, 'policy parse rejection');

      // U1: the same PR is evaluated by the edited policy, not a shadow result.  A
      // policy-only mix edit changes the slot and the actual lane follows it.
      const u1Doc = clone(llmPackView('review-mix'));
      u1Doc.review_mix = { terra: 100, 'claude-acp': 0, 'gemini-acp': 0 };
      const u1 = parseReviewMixPolicy(u1Doc);
      const edited = decideReviewer({ pr: PR, policy: u1, signals: null });
      if (edited.reviewer !== 'terra' || edited.order[0] !== 'terra') return fail('U1 same-PR edited policy lane', edited, { reviewer: 'terra', first: 'terra' });
      const u1Lane = reviewerLane(edited.reviewer, u1, 'native');
      if (u1Lane.acp || u1Lane.nativeSubscriptionProvider !== 'openai-codex') return fail('U1 same-PR real native lane', u1Lane, { acp: false, nativeSubscriptionProvider: 'openai-codex' });

      ctx.recorder.event('review-no-hardcoded-reviewers', {
        rows: ['C1', 'E1', 'E2', 'E3', 'U1'],
        reviewerRows: keys,
        unchangedDecision: first.reviewer,
        editedDecision: edited.reviewer,
        catalogRoute: addedRoute.name,
        catalogBilling: addedRoute.billing,
        synthetic: true,
        network: 'none',
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`scene exception: ${String(error)}`, 'scene exception');
    } finally {
      if (saved.policyDir === undefined) delete process.env.LLM_POLICY_PACK_DIR; else process.env.LLM_POLICY_PACK_DIR = saved.policyDir;
      if (saved.catalogFile === undefined) delete process.env.LLM_CATALOG_FILE; else process.env.LLM_CATALOG_FILE = saved.catalogFile;
      if (saved.stateDir === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved.stateDir;
      resetLlmPackCache();
      resetResourceFactsCache();
    }
  },
}];

function loadLlmPackPolicy(): ReviewMixPolicy {
  return parseReviewMixPolicy(llmPackView('review-mix'));
}
