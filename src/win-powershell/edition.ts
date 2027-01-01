// POWERSHELL-PICKS-51-WHEN-NEEDED — PowerShell 7 of Elanous first; Windows PowerShell 5.1 when the script, or a module it loads, says that it needs it.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { legacyPowerShell, resolvePowerShell } from '../platform/win-powershell-child.cjs';

export type PowerShellEdition = '5.1' | '7';
const cache = new Map<string, { mtime: number; size: number; desktop: boolean }>();

function desktopManifest(file: string): boolean {
  try {
    const stat = statSync(file);
    const prior = cache.get(file);
    if (prior && prior.mtime === stat.mtimeMs && prior.size === stat.size) return prior.desktop;
    const text = readFileSync(file, 'utf8').replace(/<#(?:.|\n)*?#>/g, '').replace(/#.*$/gm, '');
    const entry = /\bCompatiblePSEditions\s*=\s*(?:@\s*\(([^)]*)\)|([^\r\n;}]+))/i.exec(text);
    const values = [...(entry?.[1] ?? entry?.[2] ?? '').matchAll(/['"]([^'"]+)['"]/g)].map(m => m[1]!.toLowerCase());
    const desktop = values.includes('desktop') && !values.includes('core');
    cache.set(file, { mtime: stat.mtimeMs, size: stat.size, desktop });
    return desktop;
  } catch { return false; }
}

function manifests(root: string, module: string): string[] {
  const dir = join(root, module);
  const result = [join(dir, `${module}.psd1`)];
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && /^\d+(?:\.\d+)*$/.test(entry.name)) result.push(join(dir, entry.name, `${module}.psd1`));
    }
  } catch { /* absent module folder */ }
  return result;
}

export function selectPowerShellEdition(script: string, explicit: PowerShellEdition | undefined, roots: readonly string[]): PowerShellEdition | undefined {
  if (explicit) return explicit;
  if (/^\s*#requires\s+[^\r\n]*(?:-PSEdition\s+['"]?Desktop\b|-Version\s+['"]?5\.1\b)/im.test(script)) return '5.1';
  const imports = /(?:^|[;\r\n])\s*(?:Import-Module|ipmo)\s+(?:-Name\s+)?['"]?([\w.-]+)/gim;
  for (const match of script.matchAll(imports)) {
    const name = match[1]!;
    if (roots.some(root => manifests(root, name).some(desktopManifest))) return '5.1';
  }
  return undefined;
}

export function legacyModuleRoots(env: NodeJS.ProcessEnv): string[] {
  const roots: string[] = [];
  if (env.USERPROFILE) roots.push(join(env.USERPROFILE, 'Documents', 'WindowsPowerShell', 'Modules'));
  if (env.ProgramFiles) roots.push(join(env.ProgramFiles, 'WindowsPowerShell', 'Modules'));
  if (env.SystemRoot || env.SYSTEMROOT) roots.push(join(env.SystemRoot ?? env.SYSTEMROOT!, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules'));
  return roots.map(root => resolve(root));
}

export function choosePowerShell(script: string, explicit: PowerShellEdition | undefined, env: NodeJS.ProcessEnv = process.env, roots = legacyModuleRoots(env), machine: { legacyFile?: string; resolve?: typeof resolvePowerShell } = {}) {
  const selected = selectPowerShellEdition(script, explicit, roots);
  if (selected === '5.1') {
    const file = machine.legacyFile ?? legacyPowerShell(env);
    return existsSync(file) ? { file, version: '5.1', error: undefined } : { file: '', version: '5.1', error: 'Windows PowerShell 5.1 is not installed on this PC.' };
  }
  const runtime = (machine.resolve ?? resolvePowerShell)(env);
  if (selected === '7' && !runtime.version) return { file: '', version: '7', error: 'PowerShell 7 is not installed on this PC.' };
  if (!runtime.version && !existsSync(runtime.file)) return { file: '', version: '5.1', error: 'Windows PowerShell 5.1 is not installed on this PC.' };
  return { ...runtime, version: runtime.version ?? '5.1', error: undefined };
}
