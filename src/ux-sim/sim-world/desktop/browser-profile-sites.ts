// Sim-world device for ELANOUS-BROWSER-PROFILES: fake sites behind per-box cookie jars, an Aside body that can drop off or
// fail mid-visit, and the built-in agent tab (its own jar) — only the outside world is fake. The router (BrowserContract) and the profile book
// (ProfileBook · file store under the scenario universe) are the real ones.
// Jars: `aside:<sub-profile>` for each Aside sub-profile · `desktop` for the built-in agent tab · `desktop:<box>` for a named box of the
// built-in browser.
// A site answers «signed in as <account>» when the jar holds its cookie, else a sign-in wall (structured, like the desktop
// pane's handoff facts). Redirects and error pages are per-URL switches.

import { BrowserContract, parseContractPolicy, type ContractPorts, type VisitBox, type VisitDriverPort } from '../../../browser-contract/contract.js';
import { fileProfileStore, parseProfilesPolicy, ProfileBook } from '../../../browser-contract/profiles.js';

export interface ProfileSitesWorld {
  contract: BrowserContract;
  book: ProfileBook;
  clock: { now: number };
  /** jar id → host → account. */
  jars: Map<string, Map<string, string>>;
  /** Every page load: which jar served which host. */
  loads: Array<{ jar: string; host: string; account: string | null }>;
  /** Aside sub-profiles the driver was asked for. */
  asideBoxes: string[];
  aside: { up: boolean; failNext: boolean };
  /** The Aside visit could not count password fields (fact absent). */
  unmeasured: boolean;
  /** `signInCode`: the pane says «a sign-in is needed» as its own answer (not ok), like a step that ended at a sign-in page. */
  desktop: { up: boolean; signInCode: boolean };
  /** The person's answer when a box would run in Aside for the first time, and the boxes that asked. */
  consent: { answer: boolean; asked: string[] };
  redirects: Map<string, string>;
  signIn(jar: string, host: string, account: string): void;
  expire(jar: string, host: string): void;
  universeRoot: string;
}

type BrowserFixture = ProfileSitesWorld & { publicPages: Map<string, { title: string; text: string }> };

export function profileSitesWorld(universeRoot: string): BrowserFixture {
  const clock = { now: Date.parse('2026-12-06T03:30:00Z') };
  const jars = new Map<string, Map<string, string>>();
  const loads: ProfileSitesWorld['loads'] = [];
  const asideBoxes: string[] = [];
  const aside = { up: true, failNext: false };
  const desktop = { up: true, signInCode: false };
  const consent: ProfileSitesWorld['consent'] = { answer: false, asked: [] };
  const redirects = new Map<string, string>();
  const publicPages: BrowserFixture['publicPages'] = new Map();
  const desktopUrls = new Map<string, string>();

  const jar = (id: string) => { let j = jars.get(id); if (!j) { j = new Map(); jars.set(id, j); } return j; };
  const load = (jarId: string, url: string) => {
    const final = redirects.get(url) ?? url;
    const host = new URL(final).hostname;
    const account = jar(jarId).get(host) ?? null;
    loads.push({ jar: jarId, host, account });
    return { final, host, account };
  };

  const asideDriver = (box?: VisitBox): VisitDriverPort => ({
    async probe() {
      if (!aside.up) return { ok: false, code: 'unavailable', reason: 'aside is not installed on this machine' };
      if (!box) return { ok: false, code: 'refused', reason: 'Aside needs an explicitly chosen browser profile (the default profile is never driven)' };
      return { ok: true };
    },
    async visit(req) {
      if (aside.failNext) { aside.failNext = false; throw Object.assign(new Error('aside repl exited 1'), { code: 'provider-error' }); }
      asideBoxes.push(box!.profile);
      const destination = new URL(req.url);
      // A fake site's sign-out response deletes only the cookie presented by this browser box.
      if (destination.pathname === '/logout') jar(`aside:${box!.profile}`).delete(destination.hostname);
      const page = load(`aside:${box!.profile}`, req.url);
      return {
        url: page.final,
        title: page.account ? `Home — ${page.account}` : 'Sign in',
        text: page.account ? `signed in as ${page.account}` : 'Sign in to continue',
        screenshotPath: null,
        // Like the real Aside visit script: the count of visible password fields is the structured wall fact.
        session: { provider: 'aside', isolation: 'human', profile: box!.profile, ...(world.unmeasured ? {} : { passwordFields: page.account ? 0 : 1 }) },
      };
    },
  });

  const ports: ContractPorts = {
    async runTool(tool, args) {
      if (!desktop.up) return { ok: false, code: 'desktop-not-running', output: 'the Elanous desktop app is not running' };
      const jarId = typeof args.browserProfile === 'string' ? `desktop:${args.browserProfile}` : 'desktop';
      if (tool === 'desktop_browser_open') desktopUrls.set(jarId, String(args.url));
      if (tool === 'desktop_browser_open' || tool === 'desktop_browser_snapshot' || tool === 'desktop_browser_click') {
        const page = load(jarId, desktopUrls.get(jarId) ?? '');
        desktopUrls.set(jarId, page.final);
        const fixture = publicPages.get(page.final);
        if (fixture) return { ok: true, url: page.final, title: fixture.title, output: fixture.text };
        const base = { ok: true, url: page.final, title: page.account ? `Home — ${page.account}` : 'Sign in' };
        // The desktop pane hands a sign-in wall to the person and says so in structured facts (handoff.reason).
        if (!page.account && desktop.signInCode) return { ok: false, code: 'login-required', url: page.final, loginSite: page.host, handoff: { space: 'agent', mode: 'handed-off', reason: 'login' }, output: 'A sign-in is needed.' };
        return page.account ? { ...base, output: `signed in as ${page.account}` } : { ...base, handoff: { space: 'agent', mode: 'handed-off', reason: 'login' }, output: 'Sign in to continue' };
      }
      if (tool === 'desktop_browser_state' || tool === 'desktop_browser_takeover') {
        const url = desktopUrls.get(jarId);
        const signedIn = url !== undefined && jar(jarId).has(new URL(url).hostname);
        const mode = tool === 'desktop_browser_takeover' && signedIn ? 'agent' : signedIn ? 'returned' : 'handed-off';
        return { ok: true, ...(url ? { url } : {}), handoff: { space: 'agent', mode, ...(signedIn ? {} : { reason: 'login' }) }, output: mode };
      }
      return { ok: true, output: 'ok' };
    },
    present: (body) => body === 'desktop' && desktop.up,
    async visitDriver(provider, box) { return provider === 'aside' ? asideDriver(box) : null; },
    async askAsideConsent(profile) { consent.asked.push(profile); return consent.answer; },
    shotPath: () => `${universeRoot}/shot.png`,
    configDir: () => universeRoot,
    now: () => clock.now,
  };
  const profilesPolicy = parseProfilesPolicy();
  const book = new ProfileBook(profilesPolicy, fileProfileStore(universeRoot, profilesPolicy), () => clock.now);
  ports.profiles = () => book;
  const contract = new BrowserContract(parseContractPolicy(), ports);
  const world: BrowserFixture = {
    contract, book, clock, jars, loads, asideBoxes, aside, desktop, consent, redirects, publicPages, universeRoot, unmeasured: false,
    signIn: (id, host, account) => { jar(id).set(host, account); },
    expire: (id, host) => { jar(id).delete(host); },
  };
  return world;
}
