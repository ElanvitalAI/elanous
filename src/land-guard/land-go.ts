import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** A direct land without a train rendezvous proceeds as before. */
export async function landGo(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const dir = env.LAND_GO_DIR;
  if (!dir) return 0;
  const pr = env.OPS_IN_PR ?? '', head = env.OPS_IN_HEAD ?? '';
  if (!pr || !head) { console.error('HOLD missing PR or head'); return 75; }
  let main: string;
  try { main = readFileSync(join(env.OPS_RUN_DIR!, 'main'), 'utf8').trim(); }
  catch { console.error('HOLD cannot read guard main'); return 75; }
  writeFileSync(join(dir, 'ready'), JSON.stringify({ pr, head, main }));
  for (;;) {
    const until = Number(env.LAND_GO_UNTIL);
    if (!Number.isFinite(until) || Date.now() >= until) return 75;
    const pid = Number(env.LAND_GO_PARENT);
    if (!Number.isInteger(pid) || pid <= 0) return 75;
    try { process.kill(pid, 0); } catch { return 75; }
    try {
      const value = readFileSync(join(dir, 'go'), 'utf8').trim();
      if (value.startsWith('no:')) { console.error(`HOLD ${value.slice(3).trim()}`); return 75; }
      const go = JSON.parse(value);
      if (String(go.pr) === pr && go.head === head) return 0;
    } catch { /* absent or incomplete; wait for the parent */ }
    // The parent answers through a file: look ten times a second until its answer or the deadline.
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

if (import.meta.main) process.exitCode = await landGo();
