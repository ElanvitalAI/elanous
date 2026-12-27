import { expect, test } from 'bun:test';
import { parsePersonaYaml } from './loader.js';

const base = 'personaId: owner\ndisplayName: Owner\nbot: {memory: true, connections: [], automations: [], callableBy: me, ';

test('numeric budget and model have actionable rejection reasons', () => {
  const numeric = 42;
  const budget = parsePersonaYaml(`${base}budget: ${numeric}}\n`, 'owner.yaml');
  expect(budget.ok ? '' : budget.error.message).toBe('bot.budget must name an operating value, not a number');
  const model = parsePersonaYaml(`${base}model: gpt-4}\n`, 'owner.yaml');
  expect(model.ok ? '' : model.error.message).toBe('bot.model is not allowed; models are selected outside the bot file');
});

test('documented bot fields are validated without losing legacy output', () => {
  const documented = parsePersonaYaml('personaId: specialist\ndisplayName: Specialist\nbot: {memory: on, connections: [], automations: [], respond_to: owner, workplace: {kind: project, tools: [terminal], checks: [tests]}}\n', 'specialist.yaml');
  expect(documented.ok && documented.profile.bot).toEqual({ memory: true, connections: [], automations: [], callableBy: 'me', workplace: { kind: 'project', tools: ['terminal'], checks: ['tests'] } });
  expect(documented.ok && documented.profile.botPreparation).toEqual({ status: 'in preparation', fields: ['workplace'] });
  const invalid = parsePersonaYaml(`${base}workplace: {kind: project, tools: [], checks: [], model: gpt-4}}\n`, 'bad.yaml');
  expect(invalid.ok ? '' : invalid.error.message).toBe('bot.workplace.model is not supported');
  const legacy = parsePersonaYaml('personaId: legacy\ndisplayName: Legacy\nmodels: {primary: auto}\n', 'legacy.yaml');
  expect(legacy).toEqual({ ok: true, profile: { personaId: 'legacy', displayName: 'Legacy', models: { primary: 'auto' } } });
});
