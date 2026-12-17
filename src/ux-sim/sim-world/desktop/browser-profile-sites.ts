// Sim-world device for ELANOUS-BROWSER-PROFILES: fake sites behind per-box cookie jars, an Aside body that can drop off or
// fail mid-visit, and the built-in agent tab (its own jar) — only the outside world is fake. The router (BrowserContract) and the profile book
// (ProfileBook · file store under the scenario universe) are the real ones.
// Jars: `aside:<sub-profile>` for each Aside sub-profile · `desktop` for the built-in agent tab (one jar in stage 0).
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
  desktop: { up: boolean };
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
  const desktop = { up: true };
  const redirects = new Map<string, string>();
  const publicPages: BrowserFixture['publicPages'] = new Map();
  let desktopUrl = '';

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
      if (tool === 'desktop_browser_open') desktopUrl = String(args.url);
      if (tool === 'desktop_browser_open' || tool === 'desktop_browser_snapshot' || tool === 'desktop_browser_click') {
        const page = load('desktop', desktopUrl);
        desktopUrl = page.final;
        const fixture = publicPages.get(page.final);
        if (fixture) return { ok: true, url: page.final, title: fixture.title, output: fixture.text };
        const base = { ok: true, url: page.final, title: page.account ? `Home — ${page.account}` : 'Sign in' };
        // The desktop pane hands a sign-in wall to the person and says so in structured facts (handoff.reason).
        return page.account ? { ...base, output: `signed in as ${page.account}` } : { ...base, handoff: { space: 'agent', mode: 'handed-off', reason: 'login' }, output: 'Sign in to continue' };
      }
      return { ok: true, output: 'ok' };
    },
    present: (body) => body === 'desktop' && desktop.up,
    async visitDriver(provider, box) { return provider === 'aside' ? asideDriver(box) : null; },
    shotPath: () => `${universeRoot}/shot.png`,
    configDir: () => universeRoot,
    now: () => clock.now,
  };
  const profilesPolicy = parseProfilesPolicy();
  const book = new ProfileBook(profilesPolicy, fileProfileStore(universeRoot, profilesPolicy), () => clock.now);
  ports.profiles = () => book;
  const contract = new BrowserContract(parseContractPolicy(), ports);
  const world: BrowserFixture = {
    contract, book, clock, jars, loads, asideBoxes, aside, desktop, redirects, publicPages, universeRoot, unmeasured: false,
    signIn: (id, host, account) => { jar(id).set(host, account); },
    expire: (id, host) => { jar(id).delete(host); },
  };
  return world;
}
