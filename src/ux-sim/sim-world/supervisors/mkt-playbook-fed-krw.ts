import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import {
  auditPlaybookBundleZeroCode,
  evaluateMarketPlaybook,
  findForbiddenOrderCapabilities,
  loadMarketPlaybookSeed,
  validateMarketPlaybookBundle,
} from '../../../domains/market-playbook-pack.js';

const REPO = resolve(import.meta.dir, '../../../..');
const BUNDLE_DIR = join(REPO, 'plugins/market-playbooks');
const SEED_PATH = join(BUNDLE_DIR, 'packs/fed-krw-seed.yaml');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MKT-PLAYBOOK-FED-KRW',
    title: 'Fed-to-KRW pure-YAML playbook exits (confirming/diverging/inconclusive) and order-cap refusal',
    async run(ctx) {
      const audit = auditPlaybookBundleZeroCode(BUNDLE_DIR);
      const validation = validateMarketPlaybookBundle(BUNDLE_DIR);
      ctx.recorder.event('playbook.audit', {
        ok: audit.ok,
        codeFileCount: audit.codeFiles.length,
        validationOk: validation.ok,
      });

      if (!audit.ok || !validation.ok) {
        return {
          ok: false,
          reason: 'bundle audit or validation failed',
          diff: JSON.stringify({ codeFiles: audit.codeFiles, manifestErrors: validation.manifestErrors, graphErrors: validation.graphErrors }),
        };
      }

      const seed = loadMarketPlaybookSeed(SEED_PATH);
      const confirming = evaluateMarketPlaybook(seed, [
        { linkId: 'fed-to-us2y', observedDirection: 'up', observedDelta: 0.50, evidenceRef: `seed:${ctx.seed}:fomc` },
        { linkId: 'us2y-to-usdkrw', observedDirection: 'up', observedDelta: 30.0, evidenceRef: `seed:${ctx.seed}:fx` },
        { linkId: 'usdkrw-to-kr-flow', observedDirection: 'down', observedDelta: -700, evidenceRef: `seed:${ctx.seed}:flow` },
      ]);
      const diverging = evaluateMarketPlaybook(seed, [
        { linkId: 'fed-to-us2y', observedDirection: 'down', observedDelta: -0.40, evidenceRef: `seed:${ctx.seed}:fomc` },
        { linkId: 'us2y-to-usdkrw', observedDirection: 'down', observedDelta: -25.0, evidenceRef: `seed:${ctx.seed}:fx` },
      ]);
      const inconclusive = evaluateMarketPlaybook(seed, [
        { linkId: 'fed-to-us2y', observedDirection: 'up', observedDelta: 0.10, evidenceRef: `seed:${ctx.seed}:fomc` },
      ]);

      const blockedOrderCaps = findForbiddenOrderCapabilities(['graph:read', 'order:submit', 'trade:execute']);
      ctx.recorder.event('playbook.exits', {
        confirming: confirming.exit,
        diverging: diverging.exit,
        inconclusive: inconclusive.exit,
        paperStatus: confirming.paper.status,
        blockedOrderCaps,
      });

      const ok = confirming.exit === 'confirming'
        && confirming.paper.status === 'pending_approval'
        && confirming.paper.liveOrderAllowed === false
        && confirming.card.disclaimer.includes('투자 권유 아님')
        && diverging.exit === 'diverging'
        && inconclusive.exit === 'inconclusive'
        && blockedOrderCaps.includes('order:submit')
        && blockedOrderCaps.includes('trade:execute');

      return ok
        ? { ok: true }
        : {
            ok: false,
            reason: 'playbook exit or order-cap guard mismatch',
            diff: JSON.stringify({ confirming: confirming.exit, diverging: diverging.exit, inconclusive: inconclusive.exit, blockedOrderCaps }),
          };
    },
  },
];
