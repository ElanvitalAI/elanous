// A scene-scoped copy of one shipped loop agent's definition with a few `policies:` numbers changed — for a scene whose subject
// is not that number (e.g. a 55- or 100-mail flood that is about triage · door tiers, not the per-tick item cap: the cap is the
// COS-V4-E* scenes' subject in cos-mail-tick-v4.ts). The copy lives in the scene's universe; `supervisorTick(…, root)` reads it.
// Every other number, the body and the triggers are the shipped ones (triggers are linked, not copied).
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const REPO = resolve(import.meta.dir, '../../../..');

/** → the loop-agents root to pass to `supervisorTick` (the copy of graphs/loop-agents/<id> with `policies` set). */
export function sceneAgentRoot(universeRoot: string, id: string, policies: Readonly<Record<string, number>>): string {
  const base = join(universeRoot, 'scene-graphs');
  const root = join(base, 'loop-agents');
  const dir = join(root, id);
  if (!existsSync(dir)) {
    mkdirSync(root, { recursive: true });
    cpSync(join(REPO, 'graphs', 'loop-agents', id), dir, { recursive: true });
    if (!existsSync(join(base, 'triggers'))) symlinkSync(join(REPO, 'graphs', 'triggers'), join(base, 'triggers'));
  }
  const file = join(dir, 'agent.yaml');
  let text = readFileSync(file, 'utf8');
  for (const [name, value] of Object.entries(policies)) {
    const re = new RegExp(`^(  ${name}:\\s*)[0-9.]+`, 'mu');
    if (!re.test(text)) throw new Error(`sceneAgentRoot: ${id} agent.yaml has no policy ${name}`);
    text = text.replace(re, `$1${value}`);
  }
  writeFileSync(file, text);
  return root;
}
