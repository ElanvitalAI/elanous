import { loadBodyLoginPolicy, runBodyLogin, type BodyLoginPorts } from '../../../kit/body-login/index.js';
import { failureReasonFromLog } from '../../../kit/review-loop/index.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { liveGeminiBlocked } from '../../../kit/review-mix/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function recoverAcp(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const host = 'sim-cloud';
  const body = 'agy';
  const policy = loadBodyLoginPolicy();
  const reviewPolicy = loadReviewMixPolicy();
  const expectedReviewer = 'gemini-acp';
  let installed = false;
  let signedIn = false;
  let approved = false;
  let support = false;
  const callback = 'http://localhost:52726/auth/callback?state=sim&code=synthetic';
  const authUrl = new URL('https://accounts.google.com/o/oauth2/auth');
  authUrl.searchParams.set('redirect_uri', 'http://localhost:52726/auth/callback');
  authUrl.searchParams.set('state', 'sim');
  const review = () => decideReviewer({
    pr: 42146, // Source: board diagnostic PR.
    policy: reviewPolicy,
    signals: {
      codexLevel: reviewPolicy.terraBlockedAt,
      claude: { account: null, home: null, looked: [], unmeasured: false },
      grokUsable: false, weeklyUsableAt: () => false,
      geminiBlocked: liveGeminiBlocked(ctx.universeRoot, 0, () => installed && signedIn),
    },
  }).reviewer;
  const fail = (diff: string): SimWorldScenarioOutcome => ({ ok: false, diff });

  if (review() !== null) return fail('The review must be blocked while the body is missing.');
  for (const error of ['Authentication required', 'ACP handshake timeout (60000ms)', 'ACP review timed out after 300s']) {
    const reason = failureReasonFromLog(JSON.stringify({ failureReason: error }));
    ctx.recorder.event('review-failure', { reason });
    if (reason !== error) return fail(`Lost distinct review failure: ${error}`);
  }

  const ports: BodyLoginPorts = {
    now: () => 0,
    reach: async () => true,
    launch: async () => installed ? { ok: true } : { ok: false, kind: 'missing', detail: 'not on PATH' },
    install: async (target, command) => {
      installed = target === host && !!command && command === policy.bodies[body].vendorInstall;
      ctx.recorder.event('vendor-install', { host: target, ok: installed });
      return { ok: installed, detail: 'Synthetic vendor installer result' };
    },
    probe: async () => ({ ok: signedIn, detail: signedIn ? 'Quota probe answered' : 'Authentication required' }),
    start: async () => ({
      url: async () => authUrl.href,
      deliver: async (url) => {
        signedIn = approved && url === callback;
        return { ok: signedIn, detail: 'Synthetic loopback callback' };
      },
      finished: async () => ({ ok: signedIn, detail: 'Synthetic ACP authentication result' }),
      close: () => {},
    }),
    approve: async () => approved ? { kind: 'callback', url: callback } : { kind: 'human', detail: 'Google account approval required' },
    notify: async () => { support = true; return true; },
    tag: async (_host, _body, state) => {
      ctx.recorder.event('body-registry', { state });
      return { ok: true, detail: 'Synthetic registry write' };
    },
  };
  const request = { host, body, account: null, install: true } as const;
  const waiting = await runBodyLogin(request, ports, policy);
  if (waiting.outcome !== 'needs-human' || waiting.step !== 'browser' || !support || review() !== null) {
    return fail(`Expected the installed body to wait for human OAuth approval, got ${waiting.outcome}/${waiting.step}.`);
  }
  approved = true;
  ctx.recorder.event('human-oauth-approved', { host });
  const recovered = await runBodyLogin(request, ports, policy);
  if (recovered.outcome !== 'ok' || recovered.step !== 'verify' || recovered.steps.some(s => s.step === 'install')) {
    return fail(`Expected OAuth verification without reinstalling, got ${recovered.outcome}/${recovered.step}.`);
  }
  const reviewer = review();
  ctx.recorder.event('reviewer-selected', { reviewer });
  return reviewer === expectedReviewer ? { ok: true } : fail(`Expected the ACP review lane to reopen, got ${reviewer}.`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AGY-HQ-HOME',
  title: 'A missing ACP body is installed, waits for human OAuth, and becomes eligible for review after verification',
  run: recoverAcp,
}];
