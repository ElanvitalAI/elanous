/** `eln desktop shot [--on <computer>]` (DESKTOP-SHOT-FROM-HQ) — the Elanous window of this or another computer, as a PNG file here. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { isComputerName, overSsh } from './over-ssh.js';

/** The picture travels as one marked line, so a greeting of the login shell cannot spoil it. */
const MARK = 'ELN-WINDOW-PNG:';
const LIMIT_MS = 40_000; // not-policy: a login shell plus one picture of a large screen over a slow hotel line
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const WHY: Record<string, string> = {
  'no-window': 'the Elanous window is not open there', minimised: 'the Elanous window is minimised there',
  busy: 'another picture is being taken there, try again', failed: 'the window could not be drawn there',
};

export interface DesktopShotDeps {
  readonly doorDir?: string;
  readonly fetch?: typeof fetch;
  readonly remote?: (computer: string) => Promise<{ code: number; stdout: string; stderr: string }>;
  readonly out?: (line: string) => void;
  readonly fail?: (line: string) => void;
  readonly now?: () => Date;
  readonly folder?: string;
}

async function takeHere(deps: DesktopShotDeps): Promise<Buffer> {
  let door: { port?: unknown; key?: unknown };
  try { door = JSON.parse(readFileSync(join(deps.doorDir ?? join(elanousStateRoot(), 'desktop'), 'window-shot-door.json'), 'utf8')) as typeof door; }
  catch { throw new Error('the Elanous app on that computer does not give its window. Open the app (newest version) and choose View › Let Headquarters See This Window'); }
  if (!Number.isInteger(door.port) || typeof door.key !== 'string') throw new Error('the door file of the app is broken; restart the app');
  const answer = await (deps.fetch ?? fetch)(`http://127.0.0.1:${door.port as number}/window`, { headers: { authorization: `Bearer ${door.key}` }, signal: AbortSignal.timeout(15_000) })
    .catch(() => { throw new Error('the Elanous app is not running there'); });
  if (answer.status === 409) throw new Error(WHY[String((await answer.json() as { why?: unknown }).why)] ?? WHY.failed);
  if (!answer.ok) throw new Error(`the Elanous app refused (${answer.status}); restart it`);
  return Buffer.from(await answer.arrayBuffer());
}

const THERE = 'eln desktop shot --out -';

export async function runDesktopShot(options: { on?: string; out?: string }, deps: DesktopShotDeps = {}): Promise<number> {
  const out = deps.out ?? ((line: string) => console.log(line)), fail = deps.fail ?? ((line: string) => console.error(line));
  try {
    if (options.on !== undefined && !isComputerName(options.on)) throw new Error('--on takes the name of a computer from your ssh settings');
    let png: Buffer;
    if (options.on === undefined) png = await takeHere(deps);
    else {
      const there = await (deps.remote ?? ((computer: string) => overSsh(computer, THERE, { keep: true, limitMs: LIMIT_MS })))(options.on);
      const line = there.stdout.split('\n').find((one) => one.startsWith(MARK));
      if (there.code !== 0 || !line) throw new Error(`${options.on}: ${there.stderr.trim().split('\n').at(-1)?.slice(0, 300) || 'no picture came back; it may need the newest Elanous'}`);
      png = Buffer.from(line.slice(MARK.length).trim(), 'base64');
    }
    if (!png.subarray(0, 4).equals(PNG)) throw new Error('what came back is not a picture');
    if (options.out === '-') { out(`${MARK}${png.toString('base64')}`); return 0; }
    const stamp = (deps.now ?? (() => new Date()))().toISOString().replace(/[:.]/gu, '-');
    const file = resolve(options.out ?? join(deps.folder ?? join(elanousStateRoot(), 'desktop', 'shots'), `${options.on ?? 'window'}-${stamp}.png`));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, png, { mode: 0o600 });
    out(file);
    return 0;
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
