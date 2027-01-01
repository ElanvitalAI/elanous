// NETWORK-PREFLIGHT-CHECK — write graphs/policies/network-preflight.yaml into scripts/network-preflight.ps1 (the standalone
// check carries its own copy: IT runs it with no repository). ASCII JSON (\u escapes) so PowerShell 5.1 parses it under any
// code page. `bun scripts/network-preflight-embed.ts` rewrites · `--check` exits 1 when the copy differs (the test runs this).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { writePs1File } from '../src/platform/win-ps1-write.js';

const ROOT = resolve(import.meta.dir, '..');
export const PS1 = join(ROOT, 'scripts/network-preflight.ps1');
const BLOCK = /# BEGIN-TARGETS \(generated - do not edit by hand\)\r?\n\$policyJson = '[^\r\n]*'\r?\n# END-TARGETS/;

/** The policy as the script embeds it: ASCII-only JSON inside one single-quoted PowerShell string. */
export function embeddedPolicyJson(yamlText: string): string {
  const p = (parse(yamlText) as { network_preflight: Record<string, unknown> }).network_preflight;
  const json = JSON.stringify({ timeout_ms: p.timeout_ms, slow_ms: p.slow_ms, kit_alternative: p.kit_alternative, targets: p.targets });
  return json.replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).replace(/'/g, "''");
}

export function embed(ps1: string, yamlText: string): string {
  if (!BLOCK.test(ps1)) throw new Error('network-preflight.ps1: BEGIN-TARGETS block missing');
  return ps1.replace(BLOCK, `# BEGIN-TARGETS (generated - do not edit by hand)\n$policyJson = '${embeddedPolicyJson(yamlText)}'\n# END-TARGETS`);
}

if (import.meta.main) {
  const yamlText = readFileSync(join(ROOT, 'graphs/policies/network-preflight.yaml'), 'utf8');
  const before = readFileSync(PS1, 'utf8');
  const after = embed(before, yamlText);
  if (process.argv.includes('--check')) {
    if (after !== before) { console.error('scripts/network-preflight.ps1 is stale: run bun scripts/network-preflight-embed.ts'); process.exit(1); }
  } else if (after !== before) writePs1File(PS1, after);
}
