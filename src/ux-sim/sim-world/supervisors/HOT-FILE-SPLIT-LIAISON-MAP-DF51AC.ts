import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { eventOf, LIAISON_MAP_PATH, loadLiaisonMap } from '../../../kit/liaison/index.js';
import type { SimWorldScenario } from '../types.js';

const id = 'HOT-FILE-SPLIT-LIAISON-MAP-DF51AC';
const { fixture } = parse(readFileSync(new URL(`../../worlds/packs/supervisors/${id}.yaml`, import.meta.url), 'utf8')) as {
  fixture: { landKey: string; landOwner: string; releaseKey: string; releaseOwner: string; unknownKey: string };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Split incident routes load from the selected liaison policy directory',
  async run(ctx) {
    const manifest = parse(readFileSync(LIAISON_MAP_PATH, 'utf8'));
    const imports: string[] | undefined = manifest.event_imports;
    if (imports?.length !== 2 || manifest.events) {
      return { ok: false, reason: 'inline-events', diff: 'Expected two incident modules and no inline incident routes' };
    }

    const path = join(ctx.universeRoot, basename(LIAISON_MAP_PATH));
    copyFileSync(LIAISON_MAP_PATH, path);
    for (const file of [...imports, ...manifest.stage_imports, manifest.board_import]) copyFileSync(join(dirname(LIAISON_MAP_PATH), file), join(ctx.universeRoot, file));

    const load = () => loadLiaisonMap(path);
    const owner = (map: ReturnType<typeof loadLiaisonMap>, key: string) =>
      map ? eventOf(map, `${key}:${ctx.seed}`)?.owner : undefined;
    const original = load();
    if (owner(original, fixture.landKey) !== fixture.landOwner || owner(original, fixture.releaseKey) !== fixture.releaseOwner || owner(original, fixture.unknownKey) !== undefined) {
      return { ok: false, reason: 'routing-drift', diff: 'Expected original land and release owners and no owner for an unknown incident' };
    }

    const leaf = join(ctx.universeRoot, imports[1]!);
    const operations = parse(readFileSync(leaf, 'utf8')) as Record<string, { match: string }>;
    operations[fixture.releaseKey]!.match = `^${fixture.unknownKey}:`;
    writeFileSync(leaf, stringify(operations));
    const edited = load();
    if (owner(edited, fixture.unknownKey) !== fixture.releaseOwner || owner(edited, fixture.releaseKey) !== undefined) {
      return { ok: false, reason: 'module-edit-ignored', diff: 'The selected directory’s incident edit did not change routing' };
    }

    operations[fixture.landKey] = operations[fixture.releaseKey]!;
    writeFileSync(leaf, stringify(operations));
    if (load() !== null) return { ok: false, reason: 'duplicate-import', diff: 'Duplicate route was accepted' };
    ctx.recorder.event('liaison-split', { modules: imports, landOwner: fixture.landOwner, releaseOwner: fixture.releaseOwner });
    return { ok: true };
  },
}];
