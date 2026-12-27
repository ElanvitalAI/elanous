// A real BrowserContract and file-backed profile book, with only the browser device faked.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { profileSitesWorld } from '../desktop/browser-profile-sites.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-ACCOUNT-BOXES-REST-E1',
  title: 'A full account box book refuses a new box and names the existing boxes',
  async run(ctx) {
    const w = profileSitesWorld(ctx.universeRoot);
    const open = (profile: string, owner = 'captain') => w.contract.act({ action: 'open', profile, owner, args: { url: 'https://shop.example.com/' } });
    try {
      for (const name of ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel']) {
        const result = await open(name);
        assert.equal(result.ok, true, `create ${name}`);
        assert.equal(result.created, true, `new box ${name}`);
      }
      const path = join(ctx.universeRoot, 'browser-profiles', 'profiles.json');
      const before = readFileSync(path, 'utf8');
      const loads = w.loads.length;
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await open('india');
        assert.deepEqual([result.ok, result.code, result.reason], [false, 'refused', 'limit']);
        assert.equal(result.output, 'this machine already has 8 browser profiles (graphs/policies/browser-profiles.yaml max_profiles). Existing boxes: alpha, bravo, charlie, delta, echo, foxtrot, golf, hotel');
        assert.equal(readFileSync(path, 'utf8'), before, 'refusal must not alter existing boxes');
        assert.equal(w.loads.length, loads, 'refusal must not visit the browser');
      }
      const other = await open('alpha', 'other-captain');
      assert.deepEqual([other.ok, other.reason], [false, 'owned']);
      assert.equal(readFileSync(path, 'utf8'), before);
      const reused = await open('alpha');
      assert.deepEqual([reused.ok, reused.created, reused.profile], [true, false, 'alpha']);
      ctx.recorder.event('browser.account-box-limit', { refused: true, existingNames: 8, unchanged: true, retryRefused: true, existingBoxReused: true });
      return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(error.message);
      throw error;
    }
  },
}];
