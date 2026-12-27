import { deepStrictEqual, equal } from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PersonaRegistry } from '../../../persona/registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOT-BLOCK-HOLDS-BIG-BOTS', title: 'Four bot sizes share one format',
  async run(ctx) {
    try {
      const dir = join(ctx.universeRoot, 'personas');
      mkdirSync(dir, { recursive: true });
      const write = (name: string, body: string) => writeFileSync(join(dir, `${name}.yaml`), body);
      const common = 'memory: true, connections: [calendar], automations: [], callableBy: me';
      write('talk', 'personaId: talk\ndisplayName: Talk\nbot: {memory: on, connections: [calendar], automations: [], respond_to: owner}\n');
      write('specialist', `personaId: specialist\ndisplayName: Specialist\nbot: {${common}, workplace: {kind: project, tools: [terminal, browser], checks: [tests]}, may_alone: [read, draft]}\n`);
      write('watcher', `personaId: watcher\ndisplayName: Watcher\nbot: {${common}, watch: {what: resources, wakes: [schedule, event], healthy: healthy-resources}}\n`);
      write('owner', `personaId: owner\ndisplayName: Owner\nbot: {${common}, goal: {text: grow, measure: leads, report: weekly}, budget: marketing-budget, team: [bot:writer, elan:worker], hands_to: captain, from: {pack: marketing, version: v1}}\n`);
      write('budget', `personaId: badbudget\ndisplayName: Bad budget\nbot: {${common}, budget: 42}\n`);
      write('model', `personaId: badmodel\ndisplayName: Bad model\nbot: {${common}, model: gpt-4}\n`);
      write('unknown', `personaId: badunknown\ndisplayName: Bad unknown\nbot: {${common}, mystery: yes}\n`);
      write('server', `personaId: badserver\ndisplayName: Bad server\nbot: {${common}, server: example}\n`);
      write('account', `personaId: badaccount\ndisplayName: Bad account\nbot: {${common}, account: example}\n`);
      write('numerictext', `personaId: badnumeric\ndisplayName: Bad numeric\nbot: {${common}, budget: \"42\"}\n`);
      write('legacy', 'personaId: legacy\ndisplayName: Legacy\n');
      write('legacybot', `personaId: legacybot\ndisplayName: Legacy Bot\nbot: {${common}}\n`);
      write('topmodel', `personaId: topmodel\ndisplayName: Top Model\nmodel: gpt-4\nbot: {${common}}\n`);
      const result = await new PersonaRegistry().loadDir(dir);
      deepStrictEqual(result.profiles.get('talk')?.bot, { memory: true, connections: ['calendar'], automations: [], callableBy: 'me' });
      deepStrictEqual(result.profiles.get('specialist')?.bot?.workplace, { kind: 'project', tools: ['terminal', 'browser'], checks: ['tests'] });
      deepStrictEqual(result.profiles.get('specialist')?.bot?.may_alone, ['read', 'draft']);
      deepStrictEqual(result.profiles.get('specialist')?.botPreparation, { status: 'in preparation', fields: ['workplace', 'may_alone'] });
      deepStrictEqual(result.profiles.get('watcher')?.bot?.watch, { what: 'resources', wakes: ['schedule', 'event'], healthy: 'healthy-resources' });
      deepStrictEqual(result.profiles.get('owner')?.bot?.goal, { text: 'grow', measure: 'leads', report: 'weekly' });
      equal(result.profiles.get('owner')?.bot?.budget, 'marketing-budget');
      deepStrictEqual(result.profiles.get('owner')?.bot?.team, ['bot:writer', 'elan:worker']);
      equal(result.profiles.get('owner')?.bot?.hands_to, 'captain');
      deepStrictEqual(result.profiles.get('owner')?.bot?.from, { pack: 'marketing', version: 'v1' });
      deepStrictEqual(result.profiles.get('legacy'), { personaId: 'legacy', displayName: 'Legacy' });
      deepStrictEqual(result.profiles.get('legacybot'), { personaId: 'legacybot', displayName: 'Legacy Bot', bot: { memory: true, connections: ['calendar'], automations: [], callableBy: 'me' } });
      equal(result.profiles.size, 6);
      const reasons = result.errors.map(e => e.message);
      deepStrictEqual(['talk', 'specialist', 'watcher', 'owner'].map(id => result.profiles.has(id)), [true, true, true, true]);
      deepStrictEqual([result.profiles.has('talk'), result.profiles.has('specialist'), result.profiles.has('watcher'), result.profiles.has('owner'), reasons.includes('bot.model is not allowed; models are selected outside the bot file')], [true, true, true, true, true]);
      deepStrictEqual([reasons.includes('bot.budget must name an operating value, not a number'), reasons.includes('bot.model is not allowed; models are selected outside the bot file')], [true, true]);
      equal(reasons.includes('bot.budget must name an operating value, not a number'), true);
      equal(reasons.includes('bot.model is not allowed; models are selected outside the bot file'), true);
      equal(reasons.includes('bot.mystery is not supported'), true);
      equal(reasons.includes('model is not allowed in a bot file; models are selected outside the bot file'), true);
      equal(reasons.includes('bot.server is not supported'), true);
      equal(reasons.includes('bot.account is not supported'), true);
      equal(reasons.includes('bot.budget must name an operating value, not a number'), true);
      equal(result.errors.length, 7);
      return { ok: true };
    } catch (e) { return { ok: false, diff: e instanceof Error ? e.message : String(e) }; }
  },
}];
