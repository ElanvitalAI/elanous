import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { PersonaRegistry } from '../../../persona/registry.js';
import { presetsDir } from '../../../persona/presets.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-09B97AA15663E88D7189-REST-REMAINING',
  title: 'A cloned persona can be edited and loaded without a duplicate',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'persona-scene');
    mkdirSync(dir, { recursive: true });
    const source = join(presetsDir(), 'secretary.yaml');
    const original = readFileSync(source, 'utf8');
    const command = async (...args: string[]) => {
      const env: NodeJS.ProcessEnv = { ...process.env, ELANOUS_PERSONAS_DIR: dir };
      delete env.ELANOUS_CAPSULE_PROD_DISPATCH;
      const child = spawnElanousSync(['persona', ...args], {
        stateDir: ctx.universeRoot, env, encoding: 'utf8', timeout: 30000,
      });
      return { code: child.status, stdout: String(child.stdout ?? ''), stderr: String(child.stderr ?? '') };
    };
    const added = await command('add', 'Scene Colleague', '--from', 'secretary', '--json');
    if (added.code !== 0 || added.stderr) return simWorldFailure(JSON.stringify(added), 'add must succeed without an error');
    let created: { personaId?: string; path?: string; preset?: string };
    try { created = JSON.parse(added.stdout); } catch { return simWorldFailure(added.stdout, 'add must give exactly one JSON answer'); }
    const path = join(dir, 'scene-colleague.yaml');
    if (created.personaId !== 'scene-colleague' || created.path !== path || created.preset !== 'secretary') {
      return simWorldFailure(added.stdout, 'add must identify the single cloned persona');
    }
    const before = readFileSync(path, 'utf8');
    const edited = await command('edit', 'scene-colleague', '--set', 'description=Scene edited', '--json');
    if (edited.code !== 0 || edited.stderr) return simWorldFailure(JSON.stringify(edited), 'edit must succeed without an error');
    try { JSON.parse(edited.stdout); } catch { return simWorldFailure(edited.stdout, 'edit must give exactly one JSON answer'); }
    const after = readFileSync(path, 'utf8');
    const yaml = parseYaml(after) as { description?: string; preset?: { id?: string } };
    if (before === after || yaml.description !== 'Scene edited' || yaml.preset?.id !== 'secretary' || readFileSync(source, 'utf8') !== original) {
      return simWorldFailure(after, 'edit must update the clone and preserve the preset');
    }
    const registry = new PersonaRegistry();
    const loaded = await registry.loadDir(dir);
    if (loaded.errors.length || loaded.profiles.size !== 1 || loaded.profiles.get('scene-colleague')?.description !== 'Scene edited') {
      return simWorldFailure(JSON.stringify(loaded.errors), 'the runtime loader must read the edited persona');
    }
    const duplicate = await command('add', 'Scene Colleague', '--from', 'secretary', '--json');
    if (duplicate.code !== 1 || !duplicate.stderr.includes('already exists') || duplicate.stdout.trim() !== '' ||
        JSON.stringify(readdirSync(dir)) !== JSON.stringify(['scene-colleague.yaml']) || readFileSync(path, 'utf8') !== after) {
      return simWorldFailure(JSON.stringify(duplicate), 'a duplicate must be rejected without changing the one YAML');
    }
    ctx.recorder.event('persona.scene.proof', { id: 'scene-colleague', duplicateRejected: true });
    return { ok: true };
  },
}];
