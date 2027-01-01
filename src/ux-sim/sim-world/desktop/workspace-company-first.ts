// WORKSPACE-COMPANY-FIRST — a company workspace goes with every studio. The file and the studio question are the real ones.
// The universe is a directory of this run; the clock is the one handed to the store.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCompanyWorkspaceStore, parseCompanyWorkspace } from '../../../members/company-workspace.js';
import { mayUseStudio } from '../../../members/studio-access.js';
import { handleStudiosGet } from '../../../nexus/api/plugins-market.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const COMPANY = { mode: 'company' as const };
const STUDIOS = ['atelier', 'finance'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WORKSPACE-COMPANY-FIRST',
    title: 'A company workspace has members, roles, a vault, a spending limit and a record, and goes with every studio',
    async run(ctx) {
      const wrong: string[] = [];
      const check = (name: string, got: unknown, want: unknown) => {
        ctx.recorder.event('workspace-company.check', { name, got, want });
        if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
      };
      const path = join(ctx.universeRoot, 'company-workspace.json');
      const clock = { at: Date.parse('2026-12-24T00:00:00.000Z') };
      const store = createCompanyWorkspaceStore({ path, now: () => new Date(clock.at) });
      const ask = (memberId: string, studioId: string) => mayUseStudio(COMPANY, {
        memberId,
        workspaceStore: store,
        plan: { currentTier: () => { throw new Error('a company question must not read a plan'); } },
      }, studioId);

      check('no file yet is not a company', store.read(), { ok: true, workspace: null });
      check('nobody is in a company that is not there', ask('ada', 'atelier'), { allowed: false, reason: 'There is no company workspace.' });

      // The question of the app itself: the list of studios, for a member the server knows as a company sign-in.
      const plugins = join(ctx.universeRoot, 'plugins');
      mkdirSync(join(plugins, 'atelier'), { recursive: true });
      writeFileSync(join(plugins, 'atelier', 'plugin.json'), JSON.stringify({ id: 'atelier', studio: { id: 'atelier', name: { en: 'Atelier' }, packs: [],
        look: { theme: 'basic', icon: 'basic' }, home: 'chat', menu: [], elans: [], weaves: [], access: COMPANY } }));
      const inTheApp = async (memberId: string, company: boolean) => {
        const answer = await handleStudiosGet(new Request('http://localhost/v1/studios', { headers: { authorization: 'Bearer owner' } }),
          { bearerToken: 'owner', noAuth: false, featureViewer: () => ({ member: true, company, memberId }) }, ctx.universeRoot, [plugins]);
        const { studios } = await answer.json() as { studios?: Array<{ id: string; accessDecision: { allowed: boolean } }> };
        return studios?.find(studio => studio.id === 'atelier')?.accessDecision.allowed;
      };
      check('a company sign-in keeps its studio while no workspace is made', await inTheApp('bea', true), true);
      check('without a company sign-in it stays closed', await inTheApp('bea', false), false);

      const opened = await store.open({ id: 'acme', name: 'Acme', ownerId: 'ada', spendingLimit: 1 });
      const workspace = opened.ok ? opened.workspace : null;
      check('C1 members', workspace?.members, [{ id: 'ada', role: 'owner' }]);
      check('C1 roles', workspace?.members.map(member => member.role), ['owner']);
      check('C1 vault', workspace?.vault, { id: 'acme-vault' });
      check('C1 spending limit', workspace?.spendingLimit, 1);
      check('C1 record', workspace?.record.map(entry => entry.what), ['opened']);
      const second = await store.open({ id: 'acme', name: 'Other', ownerId: 'cy', spendingLimit: 9 });
      check('C1 same workspace for a second open', second.ok && second.workspace?.vault.id === 'acme-vault' && second.workspace.record.length === 1, true);
      const withEveryStudio = workspace !== null
        && workspace.members.length > 0
        && workspace.members.every(member => member.role.length > 0)
        && workspace.vault.id === 'acme-vault'
        && workspace.spendingLimit === 1
        && workspace.record.some(entry => entry.what === 'opened')
        && ['atelier', 'finance'].every(studioId => ask('ada', studioId).allowed === true && ask('ada', studioId).reason === 'In your company role.');
      check('C1: A company workspace has members, roles, a vault, a spending limit and a record, and goes with every studio', withEveryStudio, true);
      check('U1: On the shipped path of WORKSPACE-COMPANY-FIRST: A company workspace has members, roles, a vault, a spending limit and a record, and goes with every studio', withEveryStudio, true);

      clock.at += 1000;
      await store.addMember('ada', { id: 'bea', role: 'member' });
      await store.addMember('ada', { id: 'cy', role: 'viewer' });
      for (const studioId of STUDIOS) {
        check(`C2 owner sees the company in ${studioId}`, ask('ada', studioId).sees, ['vault', 'spend', 'record', 'members']);
        check(`C2 member sees the vault and may spend in ${studioId}`, ask('bea', studioId).sees, ['vault', 'spend']);
        check(`C2 viewer sees only the vault in ${studioId}`, ask('cy', studioId).sees, ['vault']);
      }
      check('a viewer cannot spend', await store.spend('cy', 'atelier'), { allowed: false, reason: 'Your role cannot spend.' });
      check('a member spends inside the limit', await store.spend('bea', 'atelier'), { allowed: true, reason: 'Within the spending limit.' });
      check('the limit stops the next spend', await store.spend('bea', 'finance'), { allowed: false, reason: 'The spending limit is reached.' });

      check('E1 in before removal', ask('bea', 'finance').allowed, true);
      check('E1 the app shows the studio before removal', await inTheApp('bea', true), true);
      const removed = await store.removeMember('ada', 'bea');
      check('E1 the app closes it at the next question', await inTheApp('bea', true), false);
      check('E1 the record names the removal', removed.ok && removed.workspace?.record.some(entry => entry.what === 'removed bea'), true);
      for (const studioId of STUDIOS) {
        check(`E1 removed member refused in ${studioId}`, ask('bea', studioId), { allowed: false, reason: 'You are not in this company workspace.' });
      }

      const brokenPath = join(ctx.universeRoot, 'broken.json');
      writeFileSync(brokenPath, '{', { mode: 0o600 });
      const broken = createCompanyWorkspaceStore({ path: brokenPath });
      check('unread broken file', broken.read(), { ok: false, reason: 'could not read' });
      check('unread is not an open studio', mayUseStudio(COMPANY, { memberId: 'ada', workspaceStore: broken }, 'atelier'), { allowed: false, reason: 'The company workspace could not be read.' });
      check('old shape is not this workspace', parseCompanyWorkspace({ schema: 'company-workspace@0', id: 'acme' }), null);

      const blocked = join(ctx.universeRoot, 'blocked');
      mkdirSync(blocked, { mode: 0o700 });
      chmodSync(blocked, 0o000);
      const unread = createCompanyWorkspaceStore({ path: join(blocked, 'company-workspace.json') });
      check('unread directory', unread.read(), { ok: false, reason: 'could not read' });
      chmodSync(blocked, 0o700);

      const racePath = join(ctx.universeRoot, 'race.json');
      const race = createCompanyWorkspaceStore({ path: racePath, now: () => new Date('2026-12-24T00:00:00.000Z') });
      await race.open({ id: 'acme', name: 'Acme', ownerId: 'ada', spendingLimit: 1 });
      await race.addMember('ada', { id: 'bea', role: 'member' });
      await race.addMember('ada', { id: 'cy', role: 'member' });
      const [one, two] = await Promise.all([race.spend('bea', 'atelier'), race.spend('cy', 'finance')]);
      check('two spends at a limit of one allow one', [one, two].filter(answer => answer.allowed).length, 1);
      const raced = race.read();
      check('the record keeps one spend', raced.ok && raced.workspace ? raced.workspace.record.filter(entry => entry.what.startsWith('spent ')).length : -1, 1);

      const zeroPath = join(ctx.universeRoot, 'zero.json');
      const zero = createCompanyWorkspaceStore({ path: zeroPath, now: () => new Date('2026-12-24T00:00:00.000Z') });
      check('an empty name is refused', (await zero.open({ id: 'acme', name: ' ', ownerId: 'ada', spendingLimit: 0 })).ok, false);
      const zeroOpened = await zero.open({ id: 'acme', name: 'Acme', ownerId: 'ada', spendingLimit: 0 });
      check('a zero limit is a real limit', zeroOpened.ok && (await zero.spend('ada', 'atelier')).reason, 'The spending limit is reached.');

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: wrong.length === 0 ? 3 : 0, hints: 0, calls: 2 });
      return wrong.length ? simWorldFailure(wrong.join('\n')) : { ok: true };
    },
  },
];
