import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { clonePreset, editPersona } from '../../../persona/presets.js';
import { parsePersonaYaml } from '../../../persona/loader.js';
import type { SimWorldScenario } from '../types.js';

// Snapshot the whole test universe except the permitted persona store; failures to read are failures, not absence.
export function outsideStore(root: string, store: string): string {
  const entries: string[] = [];
  function walk(dir: string): void {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (path === store) continue;
      const stat = lstatSync(path);
      if (stat.isDirectory()) { entries.push(`dir:${path}`); walk(path); }
      else if (stat.isSymbolicLink()) entries.push(`link:${path}:${readlinkSync(path)}`);
      else if (stat.isFile()) entries.push(`file:${path}:${readFileSync(path).toString('base64')}`);
      else entries.push(`other:${path}:${stat.mode}`);
    }
  }
  walk(root);
  return JSON.stringify(entries);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOT-ONE-CONTRACT', title: 'A bot is one persona',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'personas');
    try {
      const beforeClone = outsideStore(ctx.universeRoot, dir);
      const first = clonePreset('secretary', 'Shared', { dir });
      if (outsideStore(ctx.universeRoot, dir) !== beforeClone) throw new Error('cloning wrote outside the persona store');
      const parsed = parsePersonaYaml(readFileSync(first.path, 'utf8'), first.path);
      if (!parsed.ok || !parsed.profile.bot || readdirSync(dir).length !== 1) throw new Error('bot must be one persona file');
      if (parsed.profile.bot.memory !== true || JSON.stringify(parsed.profile.bot.connections) !== '[]' || JSON.stringify(parsed.profile.bot.automations) !== '[]') throw new Error('bot needs its own memory, connections and automations');
      editPersona(first.personaId, { displayName: 'Renamed' }, { dir });
      const found = editPersona(first.personaId, { displayName: 'Renamed Again' }, { dir });
      if (found.personaId !== first.personaId || found.displayName !== 'Renamed Again' || found.path !== first.path) throw new Error('renamed secretary not found by id');
      const second = clonePreset('secretary', 'Shared', { dir });
      const third = clonePreset('secretary', 'Shared', { dir });
      if (outsideStore(ctx.universeRoot, dir) !== beforeClone) throw new Error('cloning wrote outside the persona store');
      if (first.personaId === second.personaId || second.personaId === third.personaId) throw new Error('ids must be distinct');
      const renamed = parsePersonaYaml(readFileSync(first.path, 'utf8'), first.path);
      if (!renamed.ok || renamed.profile.personaId !== first.personaId || renamed.profile.displayName !== 'Renamed Again') throw new Error('rename changed id');
      const legacy = parsePersonaYaml('personaId: legacy\ndisplayName: Legacy\ndescription: Existing description\nsystemPrompt: Existing prompt\n', 'legacy');
      if (!legacy.ok || 'bot' in legacy.profile || legacy.profile.personaId !== 'legacy' || legacy.profile.displayName !== 'Legacy' || legacy.profile.description !== 'Existing description' || legacy.profile.systemPrompt !== 'Existing prompt') throw new Error('legacy changed');
      const invalid = parsePersonaYaml('personaId: invalid\ndisplayName: Invalid\nbot: {memory: nope, connections: [], automations: [], callableBy: me}\n', 'invalid');
      if (invalid.ok || !invalid.error.message.includes('memory')) throw new Error('invalid bot needs reason');
      const before = readdirSync(dir).sort().join(',');
      try { clonePreset('missing-preset', 'Missing', { dir }); throw new Error('missing preset accepted'); } catch (e) { if (!(e instanceof Error) || !e.message.includes('preset not found')) throw e; }
      if (readdirSync(dir).sort().join(',') !== before) throw new Error('missing preset wrote a file');
      return { ok: true };
    } catch (e) { return { ok: false, diff: e instanceof Error ? e.message : String(e) }; }
  },
}];
