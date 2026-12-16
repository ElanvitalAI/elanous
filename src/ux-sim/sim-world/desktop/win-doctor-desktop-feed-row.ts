import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, stringify } from 'yaml';
import { buildOnboardingReport, loadOnboardingPolicy } from '../../../cli/doctor-onboarding.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-DOCTOR-DESKTOP-FEED-ROW',
  title: 'Windows desktop installer guidance follows feed freshness and channel availability',
  async run(ctx) {
    const source = parse(readFileSync(new URL('../../../../graphs/policies/onboarding-tools.yaml', import.meta.url), 'utf8'));
    const feed = source.tools.find((tool: { id: string }) => tool.id === 'elanous-desktop').feed;
    function row(stdout: string, code = 0, lang = 'en') {
      const report = buildOnboardingReport({
        platform: 'win32', home: 'C:\\Users\\student', env: { LANG: lang }, exists: () => false,
        run: (cmd, args) => cmd === 'curl.exe' && args.at(-1) === feed.pointer ? { code, stdout } : null,
      }, loadOnboardingPolicy(stringify(source)));
      const desktop = report.tools.find((tool) => tool.tool === 'elanous-desktop');
      assert.equal(desktop?.status, 'human');
      return desktop?.human ?? '';
    }

    const published_at = new Date().toISOString();
    const test = JSON.stringify({ test_only: true, published_at });
    const pending = row(test);
    assert.doesNotMatch(pending, /no published/i);
    assert.match(feed.install_guide_url, /^https:\/\//);
    assert.equal(pending, `update feed in preparation · get the installer from the guide: ${feed.install_guide_url}`);
    assert.equal(row(test, 0, 'ko'), `업데이트 피드 준비 중 · 설치본은 안내 링크로: ${feed.install_guide_url}`);

    const url = new URL('setup.exe', feed.pointer).href;
    const channels = { stable: { win32: { url } } };
    assert.equal(row(JSON.stringify({ test_only: true, published_at, channels })), pending);
    assert.equal(row(JSON.stringify({ published_at: '2000-01-01T00:00:00Z', channels })), pending);
    assert.equal(row(JSON.stringify({ published_at, channels })), `download and install: ${url}`);
    assert.match(row(JSON.stringify({ published_at, channels: { stable: {} } })), /^no published Windows build yet/);
    assert.equal(row('', 22), `the update feed could not be read (${feed.pointer}) — ask the session host for the installer`);
    assert.equal(row('{'), `the update feed is not valid JSON (${feed.pointer}) — ask the session host for the installer`);
    // Hold the pointer fixed and change only policy to prove the cutoff is configurable.
    const twoDaysAgo = new Date();
    twoDaysAgo.setUTCDate(twoDaysAgo.getUTCDate() - 2);
    const sameFeed = JSON.stringify({ published_at: twoDaysAgo, channels });
    feed.max_age_days = 1;
    assert.equal(row(sameFeed), pending);
    feed.max_age_days = 3;
    assert.equal(row(sameFeed), `download and install: ${url}`);
    delete feed.install_guide_url;
    assert.equal(row(test), 'update feed in preparation · ask the session host for the installer');
    ctx.recorder.event('onboarding.desktop.feed', { pending });
    return { ok: true };
  },
}];
