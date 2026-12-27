// Who may open a studio: the plugin host, its tools and the command line give the answer of mayUseStudio, and nobody is asked for a
// plan until paid plans open. The studios here are made up; the plugin host, the router table and the plan file are the real ones.
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { authorizeRouterFeature, savingsHistoryDays } from '../../../plugins/smart-router/consumer.js';
import { canonicalEntitlementPayload } from '../../../members/entitlement-sync.js';
import { createMemberTierStore, memberTierResolver } from '../../../members/tier-store.js';
import { mayUseStudio } from '../../../members/studio-access.js';
import { PluginHost, type PluginHostOptions } from '../../../plugins/core/host.js';
import { parseStudio, type StudioDeclaration } from '../../../plugins/core/studio.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const STUDIOS: Record<string, StudioDeclaration['access']> = {
  open: { mode: 'free' }, partly: { mode: 'part', features: { PartlyTool: 'advanced', 'partly-share': 'advanced' } }, sold: { mode: 'paid', plans: ['pro'] },
  firm: { mode: 'company' }, soon: { mode: 'hidden' },
};
const tool = (id: string) => `${id[0]!.toUpperCase()}${id.slice(1)}Tool`;
const declare = (id: string, access: object) => ({ id, name: { en: id }, packs: [], look: { theme: 'basic', icon: 'basic' }, home: 'chat', menu: [], elans: [], weaves: [], access });

async function openAll(root: string, studioAccess?: PluginHostOptions['studioAccess']) {
  for (const [id, access] of Object.entries(STUDIOS)) {
    const dir = join(root, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id, name: id, main: './plugin.ts', studio: declare(id, access) }));
    writeFileSync(join(dir, 'plugin.ts'), `export default { name: '${id}', version: '1', description: '', initialState: () => ({}), panes: {}, llmTools: [{ name: '${tool(id)}', description: '', parameters: { type: 'object' }, handler: async () => 'did it' }], slashCommands: [{ name: '${id}-share', aliases: ['${id}-s'], description: '', handler: async () => { globalThis.studioShared = (globalThis.studioShared ?? 0) + 1; } }] };`);
  }
  const host = new PluginHost({ log: () => {}, hudSet: () => {}, requestRender: () => {}, focusPane: () => {} }, null, { userDir: root, packsDir: join(root, 'packs'), ...(studioAccess ? { studioAccess } : {}) });
  await host.discover();
  const seen: Record<string, string> = {};
  for (const id of Object.keys(STUDIOS)) {
    try { await host.activate(id); } catch (error) { seen[id] = (error as Error).message; continue; }
    const ran = await host.dispatchTool(tool(id), {});
    seen[id] = ran.ok ? String(ran.result) : ran.error;
    // The command by its own name and by its short name: both are asked about, and only an allowed one runs.
    const shared = globalThis as { studioShared?: number };
    for (const name of [`${id}-share`, `${id}-s`]) {
      shared.studioShared = 0;
      const said = await host.dispatchCommand(name, []).then(() => 'did it', (error: Error) => error.message);
      if (said !== seen[id] || shared.studioShared !== (said === 'did it' ? 1 : 0)) seen[name] = `${said} · ran ${shared.studioShared}`;
    }
  }
  await host.deactivateAll();
  return seen;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STUDIO-ACCESS-ONE-QUESTION',
  title: 'One question says who may open a studio, and a plan is asked only once paid plans are open',
  async run(ctx) {
    const wrong: string[] = [];
    const check = (name: string, got: unknown, want: unknown) => {
      ctx.recorder.event('studio-access.check', { name, got });
      if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${name}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
    };
    const root = join(ctx.universeRoot, 'studios');
    check('as shipped: every sold thing works, a company or hidden studio does not', await openAll(root), {
      open: 'did it', partly: 'did it', sold: 'did it',
      firm: 'firm: This studio opens in a company workspace.', soon: 'soon: This studio is not open yet.',
    });
    const shown = await simCli(['plugin', 'inspect', join(root, 'sold')], { allowPaths: [['plugin', 'inspect']], stateRoot: ctx.universeRoot, configRoot: ctx.universeRoot, env: { HOME: ctx.universeRoot } });
    const text = shown.stdout.toString();
    check('the command line gives the same answer and no word about money', [shown.exitCode, text.includes('Open to everyone.'), /\b(paid|price|payment|plan|lock)/i.test(text)], [0, true, false]);

    // The day paid plans open: only a server-signed plan file decides, and an unsigned or broken one leaves the free part.
    const signing = generateKeyPairSync('ed25519');
    const publicKeys = { 'sim-key': signing.publicKey.export({ type: 'spki', format: 'pem' }).toString() };
    const now = () => Date.parse('2026-12-25T00:00:00.000Z');
    const file = join(ctx.universeRoot, 'member-tier.json');
    const answers = () => ['open', 'partly', 'sold', 'firm', 'soon'].map(id => mayUseStudio(parseStudio(declare(id, STUDIOS[id]!)).access, { feature: tool(id), paidOpen: true, plan: createMemberTierStore({ ledgerPath: file, publicKeys, now }) }).allowed);
    const signPlan = (plan: string) => {
      const unsigned = { schema: 'member-entitlements@1' as const, keyId: 'sim-key', memberFingerprint: 'sim-member', plan, entitlements: {}, issuedAt: '2026-12-25T00:00:00.000Z', refreshAfter: '2026-12-25T01:00:00.000Z', expiresAt: '2026-12-26T00:00:00.000Z' };
      return JSON.stringify({ ...unsigned, sig: sign(null, Buffer.from(canonicalEntitlementPayload(unsigned)), signing.privateKey).toString('base64') });
    };
    const plans: Record<string, boolean[]> = {};
    for (const plan of ['free', 'pro', 'advanced', '{broken']) { writeFileSync(file, plan === '{broken' ? plan : signPlan(plan)); plans[plan] = answers(); }
    check('with paid plans open', plans, { free: [true, false, false, false, false], pro: [true, false, true, false, false], advanced: [true, true, true, false, false], '{broken': [true, false, false, false, false] });

    const shut = { firm: 'firm: This studio opens in a company workspace.', soon: 'soon: This studio is not open yet.' };
    for (const [plan, partly, sold] of [['free', 'partly: This needs the advanced plan.', 'sold: This needs the pro plan.'], ['pro', 'partly: This needs the advanced plan.', 'did it'], ['advanced', 'did it', 'did it']] as const)
      check(`the real host on the day paid plans open, ${plan}`, await openAll(root, { paidOpen: true, plan: createMemberTierStore({ fixture: plan }) }), { open: 'did it', partly, sold, ...shut });

    // The router's paid rows: free for now, except the one that makes extra AI calls and could spend credit we pay for.
    const free = createMemberTierStore({ fixture: 'free' });
    const router = (paidOpen: boolean) => {
      const member = memberTierResolver(free, { NODE_ENV: 'test' }, paidOpen);
      return [authorizeRouterFeature('router.budget_alerts', member).allowed, authorizeRouterFeature('router.strong_three_moments', member).allowed, authorizeRouterFeature('router.no-such-row', member).allowed, savingsHistoryDays(member)];
    };
    check('router, free member, as shipped', router(false), [true, false, false, Number.POSITIVE_INFINITY]);
    check('router, free member, paid plans open', router(true), [false, false, false, 7]);
    return wrong.length ? simWorldFailure(wrong.join('\n')) : { ok: true };
  },
}];
