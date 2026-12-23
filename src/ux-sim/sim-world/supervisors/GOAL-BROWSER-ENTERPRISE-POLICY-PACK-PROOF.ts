import { join } from 'node:path';
import defaults from '../../../../graphs/policies/browser-enterprise.yaml';
import { BrowserAuditLog } from '../../../browser-enterprise/audit.js';
import type { EnterprisePrincipal, EnterpriseSettings } from '../../../browser-enterprise/contract.js';
import { BrowserEnterprise } from '../../../browser-enterprise/workspace.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const APPROVED_EXT = 'abcdefghijklmnopabcdefghijklmnop';
const SECOND_EXT = 'bcdefghijklmnopabcdefghijklmnopa';
const UNAPPROVED_EXT = 'ponmlkjihgfedcbaponmlkjihgfedcba';

function makeHarness(universeRoot: string, approveAction?: () => Promise<boolean>) {
  const audit = new BrowserAuditLog(join(universeRoot, 'browser-enterprise'));
  let settings: EnterpriseSettings | undefined;
  const principals: Record<string, EnterprisePrincipal> = {
    admin: { memberId: 'admin', spaceId: 'company', role: 'admin' },
    member: { memberId: 'member', spaceId: 'company', role: 'member' },
  };
  const browser = new BrowserEnterprise({
    authenticate: async (session) => principals[session] ?? null,
    settings: async () => settings!,
    publish: async (_spaceId, next) => { settings = next; },
    audit: async (_spaceId, event) => audit.append(event),
    sharedLogin: async () => ({ username: 'member-login', password: 'synthetic-password' }),
    approveSite: async () => false,
    approveAction,
  });
  return { audit, browser };
}

async function runHappyScene(ctx: Pick<SimWorldScenarioContext, 'universeRoot' | 'recorder'>): Promise<SimWorldScenarioOutcome> {
  const failures: string[] = [];
  const check = (name: string, actual: unknown, expected: unknown) => {
    ctx.recorder.event('enterprise.policy.check', { name, actual, expected });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
  };
  const { audit, browser } = makeHarness(join(ctx.universeRoot, 'happy'));
  await browser.publishPack('admin', `
version: 1
default_decision: ask
sites:
  https://work.example: allow
  https://restricted.example: deny
default_action_decision: deny
actions:
  open: allow
  fill: allow
  evaluate: deny
extensions:
  - ${APPROVED_EXT}
`);
  const refusedSite = await browser.run('member', 'https://restricted.example/secret', 'open', async () => { throw new Error('Denied domain executed.'); });
  check('refuses denied domain', [refusedSite.status, 'card' in refusedSite && refusedSite.card.kind], ['refused', 'browser-site-policy']);
  const refusedAction = await browser.run('member', 'https://work.example/app', 'evaluate', async () => { throw new Error('Denied action executed.'); });
  check('refuses denied action', [refusedAction.status, 'card' in refusedAction && refusedAction.card.kind], ['refused', 'browser-action-policy']);
  const refusedExt = await browser.verifyExtension('member', UNAPPROVED_EXT);
  check('refuses unapproved ext', [refusedExt.status, 'card' in refusedExt && refusedExt.card.kind], ['refused', 'browser-extension-policy']);
  check('allows open', await browser.run('member', 'https://work.example/app', 'open', async (origin) => ({ origin })), { status: 'allowed', result: { origin: 'https://work.example' } });
  check('allows fill', await browser.fill('member', 'https://work.example/login', async (origin, login) => ({ origin, hasPassword: Boolean(login.password) })), { status: 'allowed', result: { origin: 'https://work.example', hasPassword: true } });
  check('allows approved ext', await browser.verifyExtension('member', APPROVED_EXT), { status: 'allowed', extensionId: APPROVED_EXT });
  const synced: string[] = [];
  await browser.syncDesktop('member', async (extensions) => { synced.push(...extensions); });
  check('syncs approved ext', synced, [APPROVED_EXT]);
  check('audits all', (await audit.list()).map((e) => [e.action, e.status]), [
    ['open', 'refused'], ['evaluate', 'refused'], ['extension', 'refused'],
    ['open', 'started'], ['open', 'allowed'], ['fill', 'started'], ['fill', 'allowed'], ['extension', 'allowed'],
  ]);
  return failures.length ? { ok: false, diff: failures.join('\n'), reason: failures[0] } : { ok: true };
}

async function runMalformedOversizedScene(ctx: Pick<SimWorldScenarioContext, 'universeRoot' | 'recorder'>): Promise<SimWorldScenarioOutcome> {
  const failures: string[] = [];
  const check = (name: string, pass: boolean) => { ctx.recorder.event('enterprise.policy.edge', { name, pass }); if (!pass) failures.push(name); };
  const { browser } = makeHarness(join(ctx.universeRoot, 'malformed'));
  await browser.publishPack('admin', { version: defaults.version, default_decision: 'deny', sites: { 'https://work.example': 'allow' }, default_action_decision: 'deny', actions: { open: 'allow' }, extensions: [APPROVED_EXT] });
  check('non-admin rejected', await browser.publishPack('member', { version: defaults.version, sites: { 'https://restricted.example': 'allow' }, extensions: [] }).then(() => false, () => true));
  const oversizedSites = Object.fromEntries(Array.from({ length: defaults.max_rules + 1 }, (_, i) => [`https://site-${i}.example`, 'allow']));
  for (const [idx, input] of ['', 'version: 1\nactions: [invalid', { version: defaults.version, sites: oversizedSites, extensions: [] }, { version: defaults.version, sites: {}, extensions: ['bad'] }].entries()) {
    check(`bad input #${idx} fails closed`, await browser.publishPack('admin', input).then(() => false, () => true));
  }
  const ok = await browser.run('member', 'https://work.example/home', 'open', async () => 'ok');
  const denied = await browser.run('member', 'https://work.example/home', 'evaluate', async () => 'nope');
  check('active policy intact', ok.status === 'allowed' && denied.status === 'refused');
  return failures.length ? { ok: false, diff: failures.join('\n'), reason: failures[0] } : { ok: true };
}

async function runConcurrentRevokeScene(ctx: Pick<SimWorldScenarioContext, 'universeRoot' | 'recorder'>): Promise<SimWorldScenarioOutcome> {
  const failures: string[] = [];
  const check = (name: string, pass: boolean) => { ctx.recorder.event('enterprise.policy.concurrent', { name, pass }); if (!pass) failures.push(name); };
  let triggerConcurrentRevoke!: () => Promise<void>;
  const { browser } = makeHarness(join(ctx.universeRoot, 'concurrent'), async () => { await triggerConcurrentRevoke(); return true; });
  await browser.publishPack('admin', { version: defaults.version, default_decision: 'deny', sites: { 'https://work.example': 'allow' }, default_action_decision: 'ask', actions: { open: 'allow', evaluate: 'allow' }, extensions: [APPROVED_EXT] });
  triggerConcurrentRevoke = () => browser.publishPack('admin', { version: defaults.version, default_decision: 'deny', sites: { 'https://work.example': 'allow' }, default_action_decision: 'deny', actions: { open: 'allow', evaluate: 'deny', export: 'deny' }, extensions: [SECOND_EXT] });
  const staleApproval = await browser.run('member', 'https://work.example/data', 'export', async () => { throw new Error('Stale approval bypassed revoked policy.'); });
  check('revoked action refused', staleApproval.status === 'refused');
  check('denied action refused', (await browser.run('member', 'https://work.example/data', 'evaluate', async () => 'nope')).status === 'refused');
  check('revoked ext refused', (await browser.verifyExtension('member', APPROVED_EXT)).status === 'refused');
  check('new policy allows open + ext', (await browser.run('member', 'https://work.example/data', 'open', async () => 'ok')).status === 'allowed' && (await browser.verifyExtension('member', SECOND_EXT)).status === 'allowed');
  return failures.length ? { ok: false, diff: failures.join('\n'), reason: failures[0] } : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-BROWSER-ENTERPRISE-POLICY-PACK-PROOF', title: 'Enterprise space policy pack enforces allowed domains, actions, and extensions with one policy', run: runHappyScene },
  { id: 'BROWSER-ENTERPRISE-POLICY-PACK-MALFORMED-OVERSIZED', title: 'Malformed, oversized, and non-admin policy pack writes fail closed without mutating active policy', run: runMalformedOversizedScene },
  { id: 'BROWSER-ENTERPRISE-POLICY-PACK-CONCURRENT-REVOKE', title: 'Concurrent policy revocation overrides stale in-flight action approval and revokes extensions', run: runConcurrentRevokeScene },
];
