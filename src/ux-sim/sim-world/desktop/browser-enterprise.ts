import { BrowserAuditLog } from '../../../browser-enterprise/audit.js';
import type { EnterpriseSettings } from '../../../browser-enterprise/contract.js';
import { BrowserEnterprise } from '../../../browser-enterprise/workspace.js';
import { parseSiteTaskPack } from '../../../browser-enterprise/task-pack.js';
import { join } from 'node:path';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-BROWSER-ENTERPRISE',
  title: 'Enterprise browser site policy, shared sign-in, audit, and extension delivery',
  run: runEnterpriseScene,
}];

export async function runEnterpriseScene(ctx: Pick<SimWorldScenarioContext, 'universeRoot'> & { recorder: Pick<SimWorldScenarioContext['recorder'], 'event'> }): Promise<SimWorldScenarioOutcome> {
  const failures: string[] = [];
  const check = (name: string, actual: unknown, expected: unknown) => {
    ctx.recorder.event('desktop.check', { name, actual, expected });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(name);
  };
  const audit = new BrowserAuditLog(join(ctx.universeRoot, 'browser-enterprise'));
    let settings: EnterpriseSettings | undefined;
    const browser = new BrowserEnterprise({
      authenticate: async session => session === 'admin' || session === 'member'
        ? { memberId: session, spaceId: 'company', role: session } : null,
      settings: async () => settings!,
      publish: async (_, next) => { settings = next; },
      audit: async (_, event) => audit.append(event),
      sharedLogin: async (space, origin) => {
        check('vault scope', [space, origin], ['company', 'https://work.example']);
        return { username: 'member-login', password: 'synthetic-password' };
      },
      approveSite: async () => false,
    });
    const extension = 'abcdefghijklmnopabcdefghijklmnop';
    const memberPolicyChange = await browser.publish('member', {}, []).then(() => true, () => false);
    check('member cannot edit policy', memberPolicyChange, false);
    await browser.publish('admin', { sites: {
      'https://restricted.example': 'deny',
      'https://work.example': 'allow',
    } }, [extension]);
    const desktop: string[] = [];
    await browser.syncDesktop('member', async extensions => { desktop.push(...extensions); });
    check('member desktop receives approved list', desktop, [extension]);
    const refused = await browser.run('member', 'https://restricted.example/path', 'open', async () => {
      throw new Error('Denied navigation was executed.');
    });
    check('admin denial card', [refused.status, 'card' in refused && refused.card.kind], ['refused', 'browser-site-policy']);
    const unapproved = await browser.run('member', 'https://unknown.example', 'open', async () => {
      throw new Error('Unapproved navigation was executed.');
    });
    check('unapproved site requires approval', unapproved.status, 'approval-required');

    const tasks = parseSiteTaskPack(`
  version: 1
  tasks:
    - id: sign-in
      origin: https://work.example
      instructions: Fill the shared sign-in.
  `);
    const filled = await browser.fill('member', tasks[0]!.origin, async (origin, login) => {
      check('credential origin', origin, 'https://work.example');
      check('synthetic credential fills', login.password === 'synthetic-password', true);
      return { filled: true };
    });
    check('fill result', filled, { status: 'allowed', result: { filled: true } });
    const events = await audit.list();
    check('audit records all attempts', events.map(({ action, status }) => [action, status]), [
      ['open', 'refused'], ['open', 'approval-required'], ['fill', 'started'], ['fill', 'allowed'],
    ]);
    check('audit excludes credentials', JSON.stringify(events).includes('synthetic-password'), false);
  if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
  return { ok: true };
}
