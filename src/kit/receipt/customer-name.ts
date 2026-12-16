import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** The launcher owns one canonical RED entry across worker hosts. A clean recheck retires it. */
export function customerNameRefusal(redRoot: string, pr: number, head: string) {
  if (!/^[a-f0-9]{7,40}$/iu.test(head)) return null;
  head = head.toLowerCase();
  if (head.length < 40) {
    // Commitment watches carry a SHA prefix. Only resolve it against this PR's launcher entries.
    let names: string[];
    try { names = readdirSync(redRoot); } catch { return null; }
    for (const name of names) {
      if (!name.startsWith(`${pr}-${head.slice(0, 12)}`)) continue;
      const sha = name.split('-customer-name.')[1];
      if (sha && /^[a-f0-9]{40}$/u.test(sha) && sha.startsWith(head)) {
        const match = readRefusal(redRoot, pr, sha);
        if (match) return match;
      }
    }
    return null;
  }
  return readRefusal(redRoot, pr, head);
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
