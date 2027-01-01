// CHAT-EDITS-A-PICTURE — Google's picture tool through the person's own Antigravity sign-in (`agy`), one turn without a screen.
// Its answer says only «started»: the picture lies in the folder of that conversation, and only there is it taken from.
import { constants, existsSync, readFileSync } from 'node:fs';
import { mkdtemp, open, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { firstAgyBinCandidate } from '../../acp/agy-bin-policy.js';
import { debug } from '../../debug/log.js';
import { createCodexExec, sanitizeCodexEnv, type CodexExecFn } from '../codex-exec/index.js';
import type { Image, ImageResult } from './contract.js';

const KIND: Readonly<Record<string, string>> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const MAX_BYTES = 30 * 1024 * 1024; // not-policy: larger than any picture the tool makes

const ownHome = (): string => process.env.HOME?.trim() || homedir();

export interface GoogleDeps { readonly home?: string; readonly bin?: () => string | null; readonly exec?: CodexExecFn; readonly env?: NodeJS.ProcessEnv }

/** Signed in with a Google account. A key that is paid by use (`modelProvider: gemini`) is not that, and is not used. */
export function googleSignedIn(home = ownHome()): boolean {
  const root = join(home, '.gemini', 'antigravity-cli');
  if (!existsSync(join(root, 'antigravity-oauth-token'))) return false;
  try { return (JSON.parse(readFileSync(join(root, 'settings.json'), 'utf8')) as { modelProvider?: unknown }).modelProvider !== 'gemini'; } catch { return true; }
}

export async function editWithGoogle(image: Image, prompt: (input: string) => string, signal: AbortSignal, deps: GoogleDeps = {}): Promise<ImageResult> {
  const home = deps.home ?? ownHome(), bin = (deps.bin ?? (() => firstAgyBinCandidate(home)))();
  if (!bin || !googleSignedIn(home)) return { status: 'unavailable', need: 'login' };
  const type = Object.entries(KIND).find(([, mime]) => mime === image.mime)?.[0];
  if (!type) return { status: 'failed' };
  const folder = await mkdtemp(join(tmpdir(), 'picture-edit-'));
  try {
    const input = `picture.${type}`;
    await writeFile(join(folder, input), image.bytes, { mode: 0o600 });
    const env = sanitizeCodexEnv(deps.env);
    for (const key of Object.keys(env)) if (/^(?:GEMINI|GOOGLE)_API_KEY$/iu.test(key)) delete env[key];
    const since = Date.now();
    const { stdout } = await (deps.exec ?? createCodexExec())(bin, ['--mode', 'accept-edits', '--sandbox', '--output-format', 'json', '-p', prompt(input)], { cwd: folder, env, signal });
    const talk = (JSON.parse(stdout.slice(stdout.indexOf('{'))) as { conversation_id?: unknown }).conversation_id;
    if (typeof talk !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(talk)) return { status: 'failed' };
    const from = join(home, '.gemini', 'antigravity-cli', 'brain', talk);
    const made = (await Promise.all((await readdir(from, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isFile()).map(async ({ name }) => {
      const mime = KIND[name.split('.').at(-1)!.toLowerCase()], { mtimeMs, size } = await stat(join(from, name));
      return { name, mime, at: mtimeMs, size };
    }))).filter((one) => one.mime && one.size > 0 && one.size <= MAX_BYTES && one.at >= since - 2000).sort((a, b) => b.at - a.at)[0]; // not-policy: a disk may keep whole seconds only
    if (!made) return { status: 'failed' };
    const file = await open(join(from, made.name), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try { return { status: 'ready', image: { bytes: await file.readFile(), mime: made.mime! } }; } finally { await file.close(); }
  } catch (error) {
    debug.log('atelier-image.google', 'failed', { error: String(error).slice(0, 200), aborted: signal.aborted });
    return { status: 'failed' };
  } finally { await rm(folder, { recursive: true, force: true }).catch(() => {}); }
}
