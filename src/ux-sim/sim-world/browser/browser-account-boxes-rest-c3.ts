// Real profile routing and file-backed profile book; only the remote sites and their cookie jars are fake.
import assert from 'node:assert/strict';
import { profileSitesWorld } from '../desktop/browser-profile-sites.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-ACCOUNT-BOXES-REST-C3',
  title: 'Signing out either account box leaves the other usable',
  async run(ctx) {
    const w = profileSitesWorld(ctx.universeRoot);
    const host = 'shop.example.com';
    const open = (profile: string) => w.contract.act({ action: 'open', profile, owner: 'captain', args: { url: 'https://shop.example.com/orders' } });
    try {
      const a = await open('alpha');
      const b = await open('bravo');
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
      ctx.recorder.event('browser.account-box-signout', { bothDirections: true, survivorReused: true });
      return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(error.message);
      throw error;
    }
  },
}];
