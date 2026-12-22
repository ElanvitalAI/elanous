import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Command } from 'commander';
import { registerDoctorEntry } from '../src/cli/doctor-entry.js';

export const manualPath = 'docs/manual/MANUAL-windows-office-automation.md';
const root = resolve(import.meta.dir, '..');
export type ManualIssue = 'safety-drift' | 'cli-drift' | 'host-literal' | 'broken-link' | 'entry-link';

/** Documentation gate: parses the real CLI registration without executing repair actions. */
export async function checkWindowsOfficeManual(markdown = readFileSync(resolve(root, manualPath), 'utf8')): Promise<ManualIssue[]> {
  const issues = new Set<ManualIssue>();
  for (const required of ['L0', 'L1', 'API/CLI first', 'supervisor verdict', 'stop latch',
    'HTTPS/Kerberos only', 'start, receipt, stop', 'UAC / secure desktop = needs-human',
    'world facts', 'policy YAML', 'user/org-scope', 'vault handles only']) {
    if (!markdown.includes(required)) issues.add('safety-drift');
  }
  // Reject literal remote targets, including short names, IPs, UNC and URL forms.
  // Variables/placeholders are the only acceptable targets in instructional commands.
  if (/(?:-ComputerName\s+|\b(?:host|hostname|account)\s*[:=]\s*)["']?(?![<$])[\w.-]+|\b(?:\d{1,3}\.){3}\d{1,3}\b|https?:\/\/|\\\\[\w.-]+\\/iu.test(markdown)) {
    issues.add('host-literal');
  }
  const blocks = [...markdown.matchAll(/```office-cli\n([\s\S]*?)```/gu)];
  if (!blocks.length) issues.add('cli-drift');
  for (const block of blocks) {
    for (const line of block[1]!.trim().split('\n')) {
      const [binary, ...args] = line.trim().split(/\s+/u);
      const program = new Command().exitOverride().configureOutput({ writeOut() {}, writeErr() {} });
      const { doctor } = registerDoctorEntry(program, { env: { LANG: 'en', NODE_ENV: 'test' } });
      doctor.action(() => {});
      try {
        if (binary !== 'eln' || args[0] !== 'doctor' || args.some(arg => !/^(?:doctor|--[a-z-]+)$/u.test(arg))) throw new Error('syntax');
        await program.parseAsync(args, { from: 'user' });
      } catch { issues.add('cli-drift'); }
    }
  }
  for (const link of markdown.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/gu)) {
    if (!existsSync(resolve(root, dirname(manualPath), link[1]!))) issues.add('broken-link');
  }
  if (!readFileSync(resolve(root, 'docs/handbook/ENTRY-MAP-2026-10-15.md'), 'utf8')
    .includes('../manual/MANUAL-windows-office-automation.md')) issues.add('entry-link');
  return [...issues];
}

if (import.meta.main) {
  const issues = await checkWindowsOfficeManual();
  console.log(JSON.stringify({ ok: issues.length === 0, issues }));
  process.exitCode = issues.length ? 1 : 0;
}
