import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PluginHost } from '../../../plugins/core/host.js';
import { verifyPluginPackage } from '../../../plugins/core/plugin-inspect-verify.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-0DED180395',
  title: 'Discovery and verification accept a valid missing studio pack',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'studio-check');
    const user = join(root, 'user');
    const dir = join(user, 'missing-studio');
    mkdirSync(dir, { recursive: true });
    const atelier = JSON.parse(readFileSync(join(import.meta.dir, '../../../../plugins/atelier-studio/plugin.json'), 'utf8'));
    const declaration = { ...atelier, id: 'missing-studio', studio: { ...atelier.studio, id: 'missing-studio', packs: ['missing-pack'] } };
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify(declaration));
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('studio.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const host = new PluginHost({ log: () => {}, hudSet: () => {}, requestRender: () => {}, focusPane: () => {} }, null, { userDir: user, packsDir: join(root, 'packs'), stateRoot: root });
    await host.discover();
    check('discovery reports missing pack', host.listStudios().find(studio => studio.id === 'missing-studio')?.missingPacks, ['missing-pack']);
    try {
      const result = verifyPluginPackage(dir);
      check('valid missing pack verifies', [result.ok, result.reasons], [true, []]);
    } catch (error) {
      failures.push(`valid missing pack verifies: ${String(error)}`);
    }
    const broken = join(user, 'broken-studio');
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, 'plugin.json'), JSON.stringify({ ...declaration, id: 'broken-studio', main: './absent.ts' }));
    try {
      check('missing declared entry still refused', verifyPluginPackage(broken).reasons, ['declared entrypoint missing: ./absent.ts']);
    } catch (error) {
      failures.push(`missing declared entry still refused: ${String(error)}`);
    }
    const invalid = join(user, 'invalid-studio');
    mkdirSync(invalid, { recursive: true });
    writeFileSync(join(invalid, 'plugin.json'), JSON.stringify({ ...declaration, id: 'invalid-studio', studio: { ...declaration.studio, packs: ['bad pack'] } }));
    let invalidError = '';
    try { verifyPluginPackage(invalid); } catch (error) { invalidError = String(error); }
    check('malformed pack still refused', invalidError.includes('studio.packs[0]: invalid id'), true);
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
