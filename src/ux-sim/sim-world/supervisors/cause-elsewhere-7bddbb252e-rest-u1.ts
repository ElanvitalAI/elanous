// CAUSE-ELSEWHERE-7BDDBB252E-REST-U1 — Live-picture freshness policy lives in computer-use.yaml and drives handleLivePictures
import {
  handleLivePictures,
  LIVE_PICTURES_PATH,
  LivePictures,
  livePicturesPolicy,
  parseLivePicturesPolicy,
  type LivePicturesView,
} from '../../../rtcu/multi-os/live-pictures.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-7BDDBB252E-REST-U1',
    title: 'Live-picture freshness policy lives in computer-use.yaml and drives handleLivePictures',
    async run(ctx) {
      // C1 / U1: graphs/policies/computer-use.yaml defines live_pictures.freshness_max_age_ms = 10000
      const policyYaml = ctx.readProduct('graphs/policies/computer-use.yaml');
      const parsedFromRepo = parseLivePicturesPolicy(policyYaml);
      // source: graphs/policies/computer-use.yaml
      const expectedDefaultMs = 10_000;
      if (parsedFromRepo.freshnessMaxAgeMs !== expectedDefaultMs || livePicturesPolicy.freshnessMaxAgeMs !== expectedDefaultMs) {
        return simWorldFailure(
          'freshness-policy-mismatch',
          `Expected freshnessMaxAgeMs=${expectedDefaultMs}; observed repo=${parsedFromRepo.freshnessMaxAgeMs}, exported=${livePicturesPolicy.freshnessMaxAgeMs}`,
        );
      }

      // Failure is not a success: invalid or missing policy must throw, never default silently.
      for (const badDoc of [{}, { live_pictures: {} }, { live_pictures: { freshness_max_age_ms: 0 } }, { live_pictures: { freshness_max_age_ms: -1 } }, { live_pictures: { freshness_max_age_ms: 1.5 } }]) {
        let threw = false;
        try {
          parseLivePicturesPolicy(badDoc);
        } catch {
          threw = true;
        }
        if (!threw) {
          return simWorldFailure('invalid-policy-accepted', `Expected parseLivePicturesPolicy to reject ${JSON.stringify(badDoc)}`);
        }
      }

      // U1: shipped HTTP entry handleLivePictures obeys an explicit freshness policy distinct from 10_000ms.
      // source: .rules/30-harness/testing-gates.md
      const customFreshnessMs = 4_000;
      const customPolicy = parseLivePicturesPolicy({ live_pictures: { freshness_max_age_ms: customFreshnessMs } });
      const customStore = new LivePictures(customPolicy);
      const t0 = 100_000;
      customStore.begin('run-custom', 'owner-1');
      customStore.publish({ runId: 'run-custom', ownerId: 'owner-1', computer: 'windows', picture: png, step: 'Windows step 1', capturedAt: t0 });

      const readAt = async (store: LivePictures, runId: string, ownerId: string | null, nowMs: number) => {
        const res = await handleLivePictures(
          new Request(`http://localhost${LIVE_PICTURES_PATH}?runId=${encodeURIComponent(runId)}`),
          { store, owner: () => ownerId, now: () => nowMs },
        );
        return { status: res.status, body: res.status === 200 ? await res.json() as LivePicturesView : null };
      };

      const customFresh = await readAt(customStore, 'run-custom', 'owner-1', t0 + customFreshnessMs);
      if (customFresh.status !== 200 || customFresh.body?.computers.windows?.old !== false || customFresh.body?.computers.windows?.live !== true || customFresh.body?.computers.windows?.ageMs !== customFreshnessMs) {
        return simWorldFailure('custom-fresh-boundary-failed', `Expected live at ${customFreshnessMs}ms; observed ${JSON.stringify(customFresh)}`);
      }

      const customStale = await readAt(customStore, 'run-custom', 'owner-1', t0 + customFreshnessMs + 1);
      if (
        customStale.status !== 200
        || customStale.body?.computers.windows?.old !== true
        || customStale.body?.computers.windows?.live !== false
        || customStale.body?.computers.windows?.ageMs !== customFreshnessMs + 1
        || customStale.body?.computers.windows?.picture !== png
        || customStale.body?.computers.windows?.step !== 'Windows step 1'
      ) {
        return simWorldFailure('custom-stale-boundary-failed', `Expected old=true and retained picture at ${customFreshnessMs + 1}ms; observed ${JSON.stringify(customStale)}`);
      }

      // E1: default store (backed by graphs/policies/computer-use.yaml) and existing auth/stop behavior stay pinned.
      const defaultStore = new LivePictures();
      const t1 = 200_000;
      defaultStore.begin('run-default', 'owner-1');
      defaultStore.publish({ runId: 'run-default', ownerId: 'owner-1', computer: 'mac', picture: png, step: 'Mac step 1', capturedAt: t1 });

      const defaultFresh = await readAt(defaultStore, 'run-default', 'owner-1', t1 + expectedDefaultMs);
      if (defaultFresh.status !== 200 || defaultFresh.body?.computers.mac?.old !== false || defaultFresh.body?.computers.mac?.live !== true) {
        return simWorldFailure('default-fresh-boundary-failed', `Expected live at ${expectedDefaultMs}ms; observed ${JSON.stringify(defaultFresh)}`);
      }
      const defaultStale = await readAt(defaultStore, 'run-default', 'owner-1', t1 + expectedDefaultMs + 1);
      if (defaultStale.status !== 200 || defaultStale.body?.computers.mac?.old !== true || defaultStale.body?.computers.mac?.live !== false) {
        return simWorldFailure('default-stale-boundary-failed', `Expected old at ${expectedDefaultMs + 1}ms; observed ${JSON.stringify(defaultStale)}`);
      }

      const unauth = await readAt(defaultStore, 'run-default', null, t1);
      const foreign = await readAt(defaultStore, 'run-default', 'owner-2', t1);
      if (unauth.status !== 401 || foreign.status !== 404) {
        return simWorldFailure('auth-boundary-failed', `Expected 401/404; observed ${unauth.status}/${foreign.status}`);
      }

      const stopRes = await handleLivePictures(
        new Request(`http://localhost${LIVE_PICTURES_PATH}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'stop', runId: 'run-default' }),
        }),
        { store: defaultStore, owner: () => 'owner-1' },
      );
      if (stopRes.status !== 200) {
        return simWorldFailure('stop-failed', `Expected 200 on stop; observed ${stopRes.status}`);
      }
      defaultStore.publish({ runId: 'run-default', ownerId: 'owner-1', computer: 'mac', picture: png, step: 'must not replace', capturedAt: t1 + expectedDefaultMs + 2 });
      const afterStop = await readAt(defaultStore, 'run-default', 'owner-1', t1 + expectedDefaultMs + 2);
      if (afterStop.body?.stopped !== true || afterStop.body?.computers.mac?.step === 'must not replace') {
        return simWorldFailure('stopped-run-accepted-frame', `Expected stopped run to reject new frame; observed ${JSON.stringify(afterStop)}`);
      }

      ctx.recorder.event('live-picture-freshness-policy', {
        defaultFreshnessMs: expectedDefaultMs,
        customFreshnessMs,
        customStaleAgeMs: customStale.body.computers.windows.ageMs,
      });
      return { ok: true };
    },
  },
];
