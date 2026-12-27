import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** The launcher owns one canonical RED entry across worker hosts. A clean recheck retires it. */
export function customerNameRefusal(redRoot: string, pr: number, head: string) {
  if (!/^[a-f0-9]{7,40}$/iu.test(head)) return null;
  head = head.toLowerCase();
  if (head.length < 40) {
    // Commitment watches carry a SHA prefix. Only resolve it against this PR's launcher entries.
    let names: string[];
    try { names = readdirSync(redRoot); } catch { names = []; }
    for (const name of names) {
      if (!name.startsWith(`${pr}-${head.slice(0, 12)}`)) continue;
      const sha = name.split('-customer-name.')[1];
      if (sha && /^[a-f0-9]{40}$/u.test(sha) && sha.startsWith(head)) {
        const match = readRefusal(redRoot, pr, sha);
        if (match) return match;
      }
    }
    return barrierRefusal(redRoot, pr, head);
  }
  return readRefusal(redRoot, pr, head) ?? barrierRefusal(redRoot, pr, head);
}

// The launcher writes this marker under its head lock before attempting RED.
// If retirement succeeded and no GREEN remains, preserve the unmeasured result.
function barrierRefusal(redRoot: string, pr: number, head: string) {
  const evidence = dirname(redRoot), locks = join(evidence, 'customer-name-locks');
  try {
    for (const name of readdirSync(locks)) {
      const sha = name.startsWith(`${pr}-`) ? name.slice(String(pr).length + 1) : '';
      if (!/^[a-f0-9]{40}$/u.test(sha) || !sha.startsWith(head)) continue;
      const file = join(locks, name);
      if (readFileSync(file, 'utf8').trim() !== 'refused') continue;
      const green = join(evidence, 'PREGATE-GREEN');
      for (const lane of readdirSync(green)) {
        if (!lane.startsWith(`${pr}-${sha.slice(0, 12)}-`)) continue;
        try {
          const receipt = JSON.parse(readFileSync(join(green, lane, 'receipt.json'), 'utf8'));
          if (receipt.pr === pr && receipt.head === sha) return { dir: file, host: '', at: statSync(file).mtimeMs };
        } catch { /* incomplete lane */ }
      }
    }
  } catch { /* no barrier or no GREEN */ }
  return null;
}

function readRefusal(redRoot: string, pr: number, head: string) {
  const dir = join(redRoot, `${pr}-${head.slice(0, 12)}-customer-name.${head}`);
  const file = join(dir, 'receipt.json');
  if (!existsSync(file)) return null;
  try {
    const r = JSON.parse(readFileSync(file, 'utf8'));
    if (r.pr !== pr || r.head !== head || r.writtenBy !== 'launcher' || r.status !== 'RED'
      || typeof r.failure !== 'string' || !r.failure.startsWith('customer-name: ')) return null;
    return { dir, host: String(r.host), at: statSync(file).mtimeMs };
  } catch { return null; }
}
