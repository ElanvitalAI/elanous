// Which graph is ours, and whether the run around it is. One rule for every door that a graph of a plugin, a member or a copy must not open:
// the real file is in graphs/ of this package and holds exactly the text that runs. Nothing in the text can say so.
// An install puts a new package beside the old one (versions/<id>/node_modules/elanous) and a run goes on with the text it began with, so the graphs/ of
// a package that was installed here before counts as well.
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { defaultGraphsDir } from '../self-implement/graphs-dir.js';

const holds = (file: string, source: string): boolean => { try { return readFileSync(file).equals(Buffer.from(source, 'utf8')); } catch { return false; } };

/** The shipped file with this text, or undefined. A file that cannot be read is not ours. */
export function shippedGraphFile(path: string, source: string, graphs: string = defaultGraphsDir()): string | undefined {
  try {
    const real = realpathSync(path), ours = realpathSync(graphs), inOurs = real.startsWith(ours + sep);
    if (inOurs && holds(real, source)) return real;
    const place = /^(.*[/\\]versions)[/\\][^/\\]+([/\\]node_modules[/\\]elanous[/\\]graphs)$/u.exec(ours);
    if (!place) return undefined;
    const [, versions, inside] = place as unknown as [string, string, string], here = /^[/\\][^/\\]+/u.exec(real.startsWith(versions + sep) ? real.slice(versions.length) : '')?.[0];
    if (!inOurs && !(here && real.startsWith(versions + here + inside + sep))) return undefined;
    if (holds(real, source)) return real;
    const rel = relative(inOurs ? ours : versions + here! + inside, real);
    // The path can lead to the package of today while the run has the text of an older one (`current`).
    for (const id of readdirSync(versions)) {
      const root = join(versions, id) + inside, file = join(root, rel);
      if (holds(file, source) && realpathSync(file).startsWith(realpathSync(root) + sep)) return realpathSync(file);
    }
  } catch { /* a file that is missing or cannot be read is not ours */ }
  return undefined;
}

/** The checkout a release was cut into, and the commit that release is: the release program names both, nothing in a graph's text can. */
export interface ReleaseCheckout { readonly root: string; readonly commit: string }

/** What git in that checkout answers, as bytes, or undefined when it cannot. Never the repository of the calling process, never the network. */
function gitAnswer(root: string, args: readonly string[]): Buffer | undefined {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith('GIT_')) delete env[name];
  // git-spawn-allow: read-only identity of the release checkout before its graph may use our recipes.
  const result = spawnSync('git', ['-C', root, ...args], { env: { ...env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' }, maxBuffer: 64 * 1024 * 1024 });
  return result.status === 0 && !result.error ? result.stdout : undefined;
}

/**
 * The file of the release checkout with this text, or undefined. The release program runs the graphs of the tree it cut, which is another
 * tree than this package, so `shippedGraphFile` does not know them. Ours is only: a real file inside graphs/ of that checkout (a link that
 * leads out of it is not), the checkout is the top of its own repository and its HEAD is the release commit, and the text that runs is
 * byte for byte both the file and what that commit holds at that path. A question git cannot answer is a no.
 */
export function releaseCheckoutFile(path: string, source: string, checkout: ReleaseCheckout): string | undefined {
  let root: string, real: string;
  try { root = realpathSync(checkout.root); real = realpathSync(path); } catch { return undefined; }
  // a file elsewhere in the checkout, and a link in graphs/ that leads to one, is not a graph of the release
  if (!real.startsWith(join(root, 'graphs') + sep)) return undefined;
  const top = gitAnswer(root, ['rev-parse', '--show-toplevel']), head = gitAnswer(root, ['rev-parse', '--verify', 'HEAD^{commit}']);
  const held = gitAnswer(root, ['cat-file', 'blob', `${checkout.commit}:${relative(root, real).split(sep).join('/')}`]);
  if (!top || !head || !held) return undefined;
  // a folder inside some other repository has that repository's HEAD, not a release's
  if (resolve(top.toString('utf8').trim()) !== root) return undefined;
  if (head.toString('utf8').trim().toLowerCase() !== checkout.commit.toLowerCase()) return undefined;
  if (!held.equals(Buffer.from(source, 'utf8'))) return undefined;
  if (!holds(real, source)) return undefined;
  return real;
}

/** The plugins that come inside this package. An installed one is a copy in the person's own folder, so `shippedText` looks for its text here. */
export const shippedPluginsDir = (): string => join(import.meta.dir, '..', '..', 'plugins');

/** A verified shipped file with exactly this text, for Play's run-local reference. */
export function shippedTextFile(source: string, graphs: string = defaultGraphsDir()): string | undefined {
  const size = Buffer.byteLength(source);
  try {
    for (const name of readdirSync(graphs, { recursive: true }) as string[]) {
      const file = join(graphs, name);
      if (/\.ya?ml$/u.test(name) && statSync(file).size === size && holds(file, source)) {
        const verified = shippedGraphFile(file, source);
        if (verified) return verified;
      }
    }
  } catch { /* unreadable files are not trusted */ }
  return undefined;
}

/** Some file in graphs/ (or the explicitly supplied directory) holds exactly this text. */
export function shippedText(source: string, graphs: string = defaultGraphsDir()): boolean {
  const size = Buffer.byteLength(source);
  try { return (readdirSync(graphs, { recursive: true }) as string[]).some(name => { const file = join(graphs, name); return /\.ya?ml$/u.test(name) && statSync(file).size === size && holds(file, source); }); } catch { return false; }
}

/** The run that is under way in this call, and whether it and all runs around it are ours. A run started inside it, also by a handler, reads this. */
export interface RunOrigin {
  ours?: boolean;
  /** The text is ours, whoever called it: it may name the handlers of ours. */
  text?: boolean;
  /** This graph may call every part of ours. Without it: the names in weave-owner-save.yaml only. */
  free?: boolean;
  /** The owner of this PC saved this graph in our window (owner-saves.ts): it may call the parts marked `owner` too. */
  owner?: boolean;
  /** The file in our graphs/ whose exact text this run started from, and the path it was asked by. A branch keeps it: the runner cut its text out of that file. */
  shipped?: { readonly path: string; readonly file: string };
  /** Set while a graph calls a part: the file and text the runner itself worked out for it, and whether they come from our own files. */
  part?: { readonly path: string; readonly source: string | undefined; readonly ours: boolean; /** the runner wrote the text itself (an organ, an Elan) */ readonly frame: boolean };
}
const around = new AsyncLocalStorage<RunOrigin>();
export const originAround = (): RunOrigin | undefined => around.getStore();
export const insideRun = <T>(origin: RunOrigin, work: () => T): T => around.run(origin, work);
