// DESKTOP-BUNDLE-PACKAGES-DECLARED — a clean build host can bundle the desktop main with what it installs, nothing more.
// 12-22 rehearsal: the leased Windows signing host installed apps/desktop only; src/ modules of the bundle need the repository's own
// packages, so the signed build stopped at «yaml». Every package the bundle takes must be a production dependency of the package.json
// its importer sees. The order of the two installs on the host is pinned in desktop-win-sign-node.test.ts.
// 🔗 내부 문서 `DESKTOP-APP`
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { desktopMainExternal, desktopMainPlugins } from '../../../../apps/desktop/scripts/build-main.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const names = (file: string, ...groups: string[]): string[] => {
  const pkg = JSON.parse(readFileSync(join(repo, file), 'utf8')) as Record<string, Record<string, string> | undefined>;
  return groups.flatMap(group => Object.keys(pkg[group] ?? {}));
};

/** Not declared as dependencies, but a clean production install (12-22, bun 1.3.5) puts them at the top level: zod comes with
 *  @agentclientprotocol/claude-agent-acp, node-pty is an optional integration that is only loaded when present. */
const TRANSITIVE = ['zod', 'node-pty'];

interface Taken { readonly name: string; readonly importer: string }

/** Packages the bundle's own source files import, with the first file that asks for each. */
async function packagesTaken(entry: string, outdir: string): Promise<Taken[]> {
  const taken = new Map<string, Taken>();
  const collect: import('bun').BunPlugin = { name: 'collect-packages', setup(build) {
    build.onResolve({ filter: /^[^./]/ }, (args) => {
      const importer = relative(repo, args.importer).split(sep).join('/');
      if (!args.importer || importer.includes('node_modules/') || args.kind === 'require-resolve' || isBuiltin(args.path) || /^(?:bun|node)(?::|$)|^[A-Za-z]:/.test(args.path)) return undefined;
      const name = args.path.split('/').slice(0, args.path.startsWith('@') ? 2 : 1).join('/');
      const scope = importer.startsWith('apps/desktop/') ? 'desktop' : 'repo';
      if (!taken.has(`${scope} ${name}`)) taken.set(`${scope} ${name}`, { name, importer });
      return undefined;
    });
  } };
  const built = await Bun.build({ entrypoints: [entry], outdir, target: 'node', external: desktopMainExternal, plugins: [collect, ...desktopMainPlugins] });
  if (!built.success) throw new AggregateError(built.logs);
  return [...taken.values()];
}

/** What a host that installed these two folders cannot resolve. Without the repository install, src/ sees no packages at all. */
export function unresolved(taken: readonly Taken[], installed: { repo: readonly string[]; desktop: readonly string[] }): string[] {
  return taken.filter(({ name, importer }) => !installed.repo.includes(name)
    && !(importer.startsWith('apps/desktop/') && installed.desktop.includes(name))).map(({ name, importer }) => `${name} ← ${importer}`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BUNDLE-PACKAGES-DECLARED',
  title: 'A clean Windows signing host installs every package the desktop main bundle takes',
  async run(ctx) {
    const work = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'desktop-bundle-packages-'));
    try {
      const taken = await packagesTaken(join(repo, 'apps/desktop/src/main.ts'), work);
      const desktop = names('apps/desktop/package.json', 'dependencies', 'devDependencies');
      const clean = unresolved(taken, { repo: [...names('package.json', 'dependencies', 'optionalDependencies'), ...TRANSITIVE], desktop });
      const desktopOnly = unresolved(taken, { repo: [], desktop });
      ctx.recorder.event('desktop.bundle-packages', { taken: taken.length, clean, desktopOnly });
      if (clean.length) return simWorldFailure(clean.join('\n'), 'The desktop bundle takes a package no clean host installs');
      if (!desktopOnly.some(line => line.startsWith('yaml '))) return simWorldFailure(JSON.stringify(desktopOnly), 'The desktop-only install was not RED');
      return { ok: true };
    } finally { rmSync(work, { recursive: true, force: true }); }
  },
}];
