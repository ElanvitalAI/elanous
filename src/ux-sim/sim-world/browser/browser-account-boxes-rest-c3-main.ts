// The real browser contract and profile book, with Aside and its per-profile cookie jars faked.
// Real profile routing and file-backed profile book; only the remote sites and their cookie jars are fake.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { profileSitesWorld } from '../desktop/browser-profile-sites.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const mainAccountBoxScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-ACCOUNT-BOXES-REST-C3',
  title: 'Signing out either account box preserves the other and leaves the other usable',
  async run(ctx) {
    const w = profileSitesWorld(ctx.universeRoot);
    w.desktop.up = false; w.consent.answer = true;
    const host = 'shop.example.com';
    const open = (profile: string) => w.contract.act({ action: 'open', profile, owner: 'captain', args: { url: 'https://shop.example.com/orders' } });
    const needed = (result: Record<string, unknown>) => (result.signIn as { needed?: unknown } | undefined)?.needed;
    try {
      w.signIn('aside:elanous-alpha', 'shop.example.com', 'alice');
      w.signIn('aside:elanous-bravo', 'shop.example.com', 'bob');
      const alpha = await open('alpha');
      const bravo = await open('bravo');
      assert.deepEqual([alpha.ok, alpha.created, alpha.asideProfile, needed(alpha), bravo.ok, bravo.created, bravo.asideProfile, needed(bravo)],
        [true, true, 'elanous-alpha', false, true, true, 'elanous-bravo', false]);
      assert.deepEqual(w.loads.map(x => x.account), ['alice', 'bob']);
      w.expire('aside:elanous-alpha', 'shop.example.com');
      const alphaOut = await open('alpha');
      const bravoStillIn = await open('bravo');
      assert.deepEqual([needed(alphaOut), bravoStillIn.ok, bravoStillIn.created, needed(bravoStillIn), w.loads.at(-1)?.account], [true, true, false, false, 'bob']);
      w.signIn('aside:elanous-alpha', 'shop.example.com', 'alice');
      assert.equal(needed(await open('alpha')), false);
      w.expire('aside:elanous-bravo', 'shop.example.com');
      const bravoOut = await open('bravo');
      const alphaStillIn = await open('alpha');
      assert.deepEqual([needed(bravoOut), alphaStillIn.ok, alphaStillIn.created, needed(alphaStillIn), w.loads.at(-1)?.account], [true, true, false, false, 'alice']);
      const clash = await w.contract.act({ action: 'open', profile: 'charlie', owner: 'captain', args: { url: 'https://shop.example.com/', asideProfile: 'elanous-alpha' } });
      assert.deepEqual([clash.ok, clash.reason], [false, 'shared-box']);
      {
        const mainRoot = join(ctx.universeRoot, 'main');
        mkdirSync(mainRoot, { recursive: true });
        const w = profileSitesWorld(mainRoot);
        w.desktop.up = false; w.consent.answer = true;
        const open = (profile: string) => w.contract.act({ action: 'open', profile, owner: 'captain', args: { url: 'https://shop.example.com/orders' } });
        w.signIn('aside:elanous-alpha', host, 'buyer-a');
        w.signIn('aside:elanous-bravo', host, 'buyer-b');
        const a = await open('alpha');
        const b = await open('bravo');
        assert.deepEqual(w.loads.map(x => x.account), ['buyer-a', 'buyer-b']);
        assert.deepEqual([a.ok, a.created, a.asideProfile, b.ok, b.created, b.asideProfile], [true, true, 'elanous-alpha', true, true, 'elanous-bravo']);
        for (const [signedOut, survivor, survivorAccount] of [['alpha', 'bravo', 'buyer-b'], ['bravo', 'alpha', 'buyer-a']] as const) {
          w.signIn('aside:elanous-alpha', host, 'buyer-a');
          w.signIn('aside:elanous-bravo', host, 'buyer-b');
          await open('alpha');
          await open('bravo');
          assert.deepEqual(w.loads.slice(-2).map(x => x.account), ['buyer-a', 'buyer-b']);
          w.expire(`aside:elanous-${signedOut}`, host);
          const loggedOut = await open(signedOut);
          const stillIn = await open(survivor);
          assert.deepEqual(w.loads.slice(-2).map(x => x.account), [null, survivorAccount]);
          assert.equal(loggedOut.signIn && (loggedOut.signIn as { needed?: boolean }).needed, true);
          assert.equal(stillIn.ok, true);
          assert.equal(stillIn.created, false);
          assert.equal((stillIn.signIn as { needed?: boolean }).needed, false);
        }
        assert.deepEqual(w.book.list().map(p => p.name), ['alpha', 'bravo']);
      }
      ctx.recorder.event('browser.account-box-signout', { bothDirections: true, survivorReused: true, existingBoxReused: true, sharedBoxRefused: true });
      return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(error.message);
      throw error;
    }
  },
}];
