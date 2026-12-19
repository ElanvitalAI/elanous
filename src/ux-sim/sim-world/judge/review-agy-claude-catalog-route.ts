import { catalogRoute } from '../../../kit/resource-facts/llm-catalog.js';
import { loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { agyClaudeHostsScene, engineArgsScene } from '../review/review-route-engine-args.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-AGY-CLAUDE-CATALOG-ROUTE',
  title: 'Only signed-in agy hosts qualify for Claude and Neon reviews',
  async run(ctx) {
    const route = catalogRoute('review.agy-claude');
    const { reviewers } = loadReviewMixPolicy();
    const hosts = agyClaudeHostsScene(ctx.universeRoot);
    const args = engineArgsScene()['agy-claude-acp'];
    const observed = { route, claude: reviewers['agy-claude'].engine, neon: reviewers['gemini-acp'].engine, hosts, args };
    ctx.recorder.event('review.agy-claude.placement', observed);

    if (route.name !== 'agy-claude-acp' || route.provider !== 'agy' || route.channel !== 'acp'
      || observed.claude !== 'agy-claude-acp' || observed.neon !== 'gemini-neon-acp') {
      return simWorldFailure(JSON.stringify(observed), 'Unexpected catalog route or reviewer engine');
    }
    if (hosts.eligible.join() !== 'worker-a,worker-b' || hosts.refused.join() !== 'worker-c'
      || hosts.neon.join() !== 'worker-a,worker-b') {
      return simWorldFailure(JSON.stringify(hosts), 'Both reviewers must select exactly the two signed-in hosts');
    }
    if (args !== `--acp --acp-backend agy --acp-model ${route.modelId}`) {
      return simWorldFailure(JSON.stringify(observed), 'Claude must run through agy ACP');
    }
    return { ok: true };
  },
}];
