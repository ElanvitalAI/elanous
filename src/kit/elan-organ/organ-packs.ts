// ELAN-ORGAN-PLUGIN-PACK — an organ is a plugin pack (대표 12-04 07:53 «연합 형상을 플러그인으로»).
//
// S: organs (graphs/loop-agents/_organs/<id>/organ.yaml) and their department templates (_templates/<t>) were read from the elanous
//    repo only — a new organ for a new domain meant a PR into the product.
// C: the organ.yaml is already the whole declaration (departments · deliverable kinds via its templates · checks · sign-off ·
//    brain grades) and the runner reads nothing else; the plugin installer already lays packages out under <state>/plugins.
// A: a plugin whose plugin.yaml names `organ:` ships the organ and its templates inside its package
//    (graphs/loop-agents/_organs/<id>/ · graphs/loop-agents/_templates/<t>/). After `eln plugin add`, loadOrgans and the template
//    lookup read the repo first and then every installed pack — no src/ edit per organ. The repo wins an id clash (the pack copy
//    is reported as shadowed, never silently merged).
//
// 세 얼굴: 관측 = `eln elan organs` lists the organ with its source (repo · plugin:<id>) ⊕ `eln plugin list --json` /
//          판단 근거 = the same organ lint as a repo organ (spec · members · verbs) / 수복과 인계 = a pack whose organ does not lint
//          is listed with its errors and never run; remove the plugin to take it away.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface ManifestOrgan { readonly id: string; readonly organ: string; readonly templates: readonly string[] }
export interface InstalledOrganPack { readonly plugin: string; readonly pkg: string; readonly organs: readonly ManifestOrgan[] }

/** `extensions["ai.elanous"].organs` of a plugin.json (compiled from plugin.yaml `organ:`) — [] when none. */
export function manifestOrgans(pluginDir: string): ManifestOrgan[] {
  try {
    const j = JSON.parse(readFileSync(join(pluginDir, 'plugin.json'), 'utf8')) as { extensions?: Record<string, { organs?: unknown }> };
    const list = j.extensions?.['ai.elanous']?.organs;
    return Array.isArray(list) ? list.filter((x): x is ManifestOrgan => !!x && typeof x === 'object' && typeof (x as ManifestOrgan).id === 'string'
      && typeof (x as ManifestOrgan).organ === 'string' && Array.isArray((x as ManifestOrgan).templates)) : [];
  } catch { return []; }
}

/** Every installed plugin package that ships an organ (state root = this process's universe unless given). Fail-open: [] when the
 *  plugin ledger cannot be read. */
export function installedOrganPacks(stateRoot?: string): InstalledOrganPack[] {
  try {
    const { listInstalledPlugins } = require('../../plugins/install/plugin-install.js') as typeof import('../../plugins/install/plugin-install.js');
    return listInstalledPlugins(stateRoot).flatMap(p => {
      const organs = manifestOrgans(p.path);
      return organs.length ? [{ plugin: p.name, pkg: resolve(p.path), organs }] : [];
    });
  } catch { return []; }
}

/** The bundled layout inside a package (the same layout as the repo's graphs/loop-agents). */
export const packOrgansDir = (pkg: string): string => join(pkg, 'graphs', 'loop-agents', '_organs');
export const packTemplatesDir = (pkg: string): string => join(pkg, 'graphs', 'loop-agents', '_templates');

/** Where a department template lives: the repo's _templates first, then each installed organ pack's. null = nowhere. */
export function templateDirIn(roots: readonly string[], template: string): string | null {
  for (const r of roots) { const d = join(r, template); if (existsSync(join(d, 'agent.yaml'))) return d; }
  return null;
}
