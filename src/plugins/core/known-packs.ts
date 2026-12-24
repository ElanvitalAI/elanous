import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import atelierProductPolicy from '../../../graphs/policies/atelier-product.yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';

const PACK_FILES = ['plugin.json', 'plugin.yaml', 'knowledge-pack.json', 'policy.yaml'];

/** Pack IDs from the product policy and installed pack directories. A directory without a pack file is not a pack. */
export function knownPackIds(packsDir = resolve(import.meta.dir, '../../../packs'), stateRoot = elanousStateRoot()): string[] {
  const installed = existsSync(packsDir) ? readdirSync(packsDir).filter(name => {
    try { return statSync(join(packsDir, name)).isDirectory() && PACK_FILES.some(file => existsSync(join(packsDir, name, file))); } catch { return false; }
  }) : [];
  // Market knowledge packs are installed as <market>/<name>/<version>, without
  // a pack manifest. Only a real version directory counts, not its parents.
  const marketRoot = join(stateRoot, 'knowledge-packs');
  const directories = (dir: string): string[] => {
    try { return readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  };
  const marketPacks = directories(marketRoot).flatMap(market =>
    directories(join(marketRoot, market)).filter(name =>
      directories(join(marketRoot, market, name)).some(version => /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][a-zA-Z0-9.-]+)?$/.test(version))));
  return [...new Set([...atelierProductPolicy.packs.map((pack: { id: string }) => pack.id), ...installed, ...marketPacks])];
}
