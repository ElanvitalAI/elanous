// ELANOUS-BROWSER-PROFILES stage 0 scenes — the real contract router and profile book over the browser-profile-sites device.
// Done-when: two profiles keep their cookies apart · the same profile is reused (no second box, no card) · a new sign-in
// raises ONE card per profile · site · an expired sign-in raises one new card · Aside dropping off stops the step and the box
// resumes when Aside is back · profile work never enters the built-in tab's shared jar (stage 1 gives it per-profile
// partitions) · names, limits and owners are enforced · results carry names only.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseProfilesPolicy } from '../../../browser-contract/profiles.js';
import { profileSitesWorld, type ProfileSitesWorld } from './browser-profile-sites.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

type Out = Record<string, unknown>;

function scene(id: string, title: string, body: (w: ProfileSitesWorld, check: (name: string, actual: unknown, expected: unknown) => void) => Promise<void>): SimWorldScenario {
  return {
    id,
    title,
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const failures: string[] = [];
      const check = (name: string, actual: unknown, expected: unknown) => {
        ctx.recorder.event('desktop.check', { name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      };
      await body(profileSitesWorld(ctx.universeRoot), check);
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    },
  };
}

const open = (w: ProfileSitesWorld, profile: string, url: string, owner = 'shop-captain', extra: Out = {}) =>
  w.contract.act({ action: 'open', profile, owner, args: { url, ...extra } });
const card = (o: Out) => (o.signIn as { card?: { title: string } } | undefined)?.card ?? null;
const cardsOnDisk = (w: ProfileSitesWorld): Array<{ profile: string; host: string }> => {
  try {
    return readFileSync(join(w.universeRoot, 'browser-profiles', 'cards.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch { return []; }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('DESKTOP-BROWSER-PROFILES-ISOLATED', 'Two profiles keep their sign-ins in separate boxes', async (w, check) => {
    w.signIn('aside:elanous-shop-us', 'shop.example.com', 'us-buyer');
    w.signIn('aside:elanous-shop-jp', 'shop.example.com', 'jp-buyer');
    const us = await open(w, 'shop-us', 'https://shop.example.com/orders');
    const jp = await open(w, 'shop-jp', 'https://shop.example.com/orders');
    check('each profile ran in its own Aside sub-profile', [us.body, us.asideProfile, jp.body, jp.asideProfile], ['aside', 'elanous-shop-us', 'aside', 'elanous-shop-jp']);
    check('each box sees only its own account', w.loads.map((l) => l.account), ['us-buyer', 'jp-buyer']);
    check('stage-1 partitions are named per profile', [us.partition, jp.partition], ['persist:elanous-browser-shop-us', 'persist:elanous-browser-shop-jp']);
    w.signIn('aside:elanous-shop-kr', 'other.example.com', 'kr-only');
    const kr = await open(w, 'shop-kr', 'https://shop.example.com/orders');
    check('a third box has no sign-in leaked from the others', w.loads.at(-1)?.account ?? null, null);
    check('the third box exists and stays apart', [kr.ok, kr.created], [true, true]);
  }),

  scene('DESKTOP-BROWSER-PROFILES-REUSE', 'The same profile is reused, not created again', async (w, check) => {
    w.signIn('aside:elanous-shop-us', 'shop.example.com', 'us-buyer');
    const first = await open(w, 'shop-us', 'https://shop.example.com/');
    const second = await open(w, 'shop-us', 'https://shop.example.com/cart', 'shop-captain', { asideProfile: 'ignored-on-reuse' });
    check('created once, then reused', [first.created, second.created], [true, false]);
    check('the box keeps its Aside sub-profile', second.asideProfile, 'elanous-shop-us');
    check('one profile in the book', w.book.list().map((p) => p.name), ['shop-us']);
    check('no sign-in card for a signed-in box', [card(first), card(second), cardsOnDisk(w).length], [null, null, 0]);
    const named = await open(w, 'shop-kr', 'https://shop.example.com/', 'shop-captain', { asideProfile: 'Korea Shop' });
    check('a new profile can map to an existing Aside sub-profile', named.asideProfile, 'Korea Shop');
    const clash = await open(w, 'shop-kr2', 'https://shop.example.com/', 'shop-captain', { asideProfile: 'elanous-shop-us' });
    check('two profiles never share one Aside sub-profile', [clash.ok, clash.reason, w.book.get('shop-kr2')], [false, 'shared-box', null]);
    const ctor = await open(w, 'constructor', 'https://shop.example.com/');
    const ctorAgain = await open(w, 'constructor', 'https://shop.example.com/');
    check('any valid name works — no inherited-property clash', [ctor.ok, ctor.created, ctorAgain.created, w.book.get('constructor')?.aside.profile], [true, true, false, 'elanous-constructor']);
    check('no profile appears from an inherited name', w.book.get('toString'), null);
  }),

  scene('DESKTOP-BROWSER-PROFILES-SIGNIN-CARD', 'A new sign-in raises one card per profile and site', async (w, check) => {
    const first = await open(w, 'ads-us', 'https://ads.example.com/');
    const again = await open(w, 'ads-us', 'https://ads.example.com/');
    const third = await open(w, 'ads-us', 'https://ads.example.com/billing');
    check('the wall raised one card', [card(first)?.title ?? null, card(again), card(third), cardsOnDisk(w).length], ['Sign in as ads-us', null, null, 1]);
    check('while the wall stays, a sign-in is still needed', [(again.signIn as Out | undefined)?.needed, (third.signIn as Out | undefined)?.needed], [true, true]);
    check('the card names the box, the site and the body — no values', cardsOnDisk(w).map((c) => [c.profile, c.host]), [['ads-us', 'ads.example.com']]);
    w.signIn('aside:elanous-ads-us', 'ads.example.com', 'ads-us-owner');
    const after = await open(w, 'ads-us', 'https://ads.example.com/');
    check('after the person signs in the step succeeds and the site is marked', [after.ok, (after.signIn as Out | undefined)?.needed, w.book.get('ads-us')?.sites.aside?.['ads.example.com']], [true, false, 'signed-in']);
    w.redirects.set('https://ads.example.com/go', 'https://login.example.net/sso');
    const redirected = await open(w, 'ads-us', 'https://ads.example.com/go');
    check('a redirect to another host asks for that host', [card(redirected) !== null, cardsOnDisk(w).at(-1)?.host], [true, 'login.example.net']);
  }),

  scene('DESKTOP-BROWSER-PROFILES-SIGNIN-EXPIRED', 'An expired sign-in raises one new card, once', async (w, check) => {
    w.signIn('aside:elanous-crm', 'crm.example.com', 'crm-agent');
    const ok = await open(w, 'crm', 'https://crm.example.com/');
    check('signed in at first', [card(ok), w.book.get('crm')?.sites.aside?.['crm.example.com']], [null, 'signed-in']);
    w.expire('aside:elanous-crm', 'crm.example.com');
    const expired = await open(w, 'crm', 'https://crm.example.com/deals');
    const stillExpired = await open(w, 'crm', 'https://crm.example.com/deals');
    check('one card for the expiry, none for the repeat', [card(expired) !== null, card(stillExpired), cardsOnDisk(w).length], [true, null, 1]);
    check('the repeat still says a sign-in is needed', (stillExpired.signIn as Out | undefined)?.needed, true);
    w.signIn('aside:elanous-crm', 'crm.example.com', 'crm-agent');
    w.unmeasured = true;
    const blind = await open(w, 'crm', 'https://crm.example.com/deals');
    check('a visit that could not count fields keeps the recorded state', [blind.ok, w.book.get('crm')?.sites.aside?.['crm.example.com']], [true, 'needs-sign-in']);
    const fresh = await open(w, 'crm', 'https://new.example.com/');
    check('unmeasured on a site never seen → sign-in unknown, not «not needed»', [(fresh.signIn as Out | undefined)?.needed, w.book.get('crm')?.sites.aside?.['new.example.com']], [null, undefined]);
    check('the card tells the person where to sign in', JSON.parse(readFileSync(join(w.universeRoot, 'browser-profiles', 'cards.jsonl'), 'utf8').trim().split('\n')[0]!).text.includes('«elanous-crm»'), true);
  }),

  scene('DESKTOP-BROWSER-PROFILES-ASIDE-DOWN', 'Aside dropping off stops the step; the box is never moved into a shared jar', async (w, check) => {
    w.signIn('aside:elanous-news', 'news.example.com', 'reader');
    w.signIn('desktop', 'news.example.com', 'someone-else');
    const viaAside = await open(w, 'news', 'https://news.example.com/', 'research-elan');
    check('Aside first, in the box', [viaAside.body, w.loads.at(-1)?.account], ['aside', 'reader']);
    w.aside.up = false;
    const down = await open(w, 'news', 'https://news.example.com/', 'research-elan');
    check('Aside down → no step, says what to do, desktop jar untouched', [down.ok, down.code, String(down.output).includes('start Aside'), w.loads.filter((l) => l.jar === 'desktop').length], [false, 'no-body', true, 0]);
    check('no sign-in card when nothing needs a sign-in', cardsOnDisk(w).length, 0);
    w.aside.up = true;
    w.aside.failNext = true;
    const flaky = await open(w, 'news', 'https://news.example.com/', 'research-elan');
    check('an Aside error mid-visit stops too and is written as friction', [flaky.ok, readFileSync(join(w.universeRoot, 'browser-contract', 'friction.jsonl'), 'utf8').includes('"body":"aside"'), w.loads.filter((l) => l.jar === 'desktop').length], [false, true, 0]);
    const back = await open(w, 'news', 'https://news.example.com/', 'research-elan');
    check('Aside back → the same box resumes, still signed in', [back.ok, back.created, w.loads.at(-1)?.account], [true, false, 'reader']);
  }),

  scene('DESKTOP-BROWSER-PROFILES-BUILTIN-NEVER-SHARED', 'Profile work never runs in the built-in tab\'s shared jar', async (w, check) => {
    w.signIn('desktop', 'mail.example.com', 'agent-own-account');
    const forced = await w.contract.act({ action: 'open', body: 'desktop', profile: 'mail-a', owner: 'shop-captain', args: { url: 'https://mail.example.com/' } });
    check('asking for the built-in tab by name with a profile is refused', [forced.ok, forced.code], [false, 'bad-request']);
    check('a refused request creates no box', [w.book.get('mail-a'), w.book.list().length], [null, 0]);
    const plain = await w.contract.act({ action: 'open', args: { url: 'https://mail.example.com/' } });
    check('work without a profile keeps using the built-in tab as before', [plain.ok, plain.body, w.loads.at(-1)?.account], [true, 'desktop', 'agent-own-account']);
    w.signIn('aside:elanous-mail-a', 'mail.example.com', 'a-account');
    const a = await open(w, 'mail-a', 'https://mail.example.com/');
    check('the profile runs in its own box beside it', [a.body, w.loads.at(-1)?.account], ['aside', 'a-account']);
    const snap = await w.contract.act({ action: 'snapshot', profile: 'mail-a', owner: 'shop-captain' });
    check('a page action the box cannot do is refused, not moved to another jar', [snap.ok, w.loads.filter((l) => l.jar === 'desktop').length], [false, 1]);
  }),

  scene('DESKTOP-BROWSER-PROFILES-GUARDS', 'Names, the profile limit and owners are enforced; results carry names only', async (w, check) => {
    const bad = await open(w, 'Shop US!', 'https://shop.example.com/');
    check('bad name refused before any browser', [bad.ok, bad.code, w.loads.length], [false, 'bad-request', 0]);
    w.signIn('aside:elanous-p0', 'shop.example.com', 'secret-account-name');
    const owned = await open(w, 'p0', 'https://shop.example.com/', 'elan-a');
    const other = await open(w, 'p0', 'https://shop.example.com/', 'elan-b');
    check('another Elan cannot use the box', [owned.ok, other.ok, other.reason], [true, false, 'owned']);
    const max = parseProfilesPolicy().maxProfiles;
    for (let i = 1; i < max; i++) await open(w, `p${i}`, 'https://shop.example.com/', 'elan-a');
    const over = await open(w, 'one-too-many', 'https://shop.example.com/', 'elan-a');
    check('the profile limit holds', [w.book.list().length, over.ok, over.reason], [max, false, 'limit']);
    const book = readFileSync(join(w.universeRoot, 'browser-profiles', 'profiles.json'), 'utf8');
    check('no account names or values in the book', book.includes('secret-account-name'), false);
    check('vault reference is a name, scoped to the profile', owned.vaultRef, 'profile:p0:site:shop.example.com');
    writeFileSync(join(w.universeRoot, 'browser-profiles', 'profiles.json'), '{ broken');
    const broken = await open(w, 'p1', 'https://shop.example.com/', 'elan-a');
    check('an unreadable book stops the step and is left as it was', [broken.ok, String(broken.output).includes('cannot be read'), readFileSync(join(w.universeRoot, 'browser-profiles', 'profiles.json'), 'utf8')], [false, true, '{ broken']);
  }),
];
