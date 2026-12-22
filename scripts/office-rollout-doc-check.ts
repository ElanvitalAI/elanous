#!/usr/bin/env bun
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnElanousSync } from '../src/instance/spawn-elanous.js';
import { loadRatchetPerTestTimeoutMs } from './ratchets/always-ratchets.js';
import { checkCommands, extractElanousCommands, type HelpRunner } from './docs-cli-check.js';
import { lintDoc } from '../src/autopilot/discovery/doc-lint.js';

export const officeManual = 'docs/manual/MANUAL-office-rollout.md';
const root = resolve(import.meta.dir, '..');
export const officeDocTimeoutMs = loadRatchetPerTestTimeoutMs(root);
export interface OfficeDocFinding { kind: string; line?: number }
// Cache only measured CLI help, never a document verdict. No live operation is run.
const helpCache = new Map<string, ReturnType<HelpRunner>>();
const isolatedHelp: HelpRunner = args => {
  const key = JSON.stringify(args);
  const cached = helpCache.get(key);
  if (cached) return cached;
  const config = mkdtempSync(join(tmpdir(), 'office-doc-help-'));
  try {
    const result = spawnElanousSync(['--config-dir', config, ...args, '--help'],
      { cwd: root, stateDir: config, encoding: 'utf8', timeout: officeDocTimeoutMs, env: { ...process.env, NO_COLOR: '1' } });
    const measured = { ok: result.status === 0, out: `${result.stdout ?? ''}\n${result.stderr ?? ''}` };
    helpCache.set(key, measured);
    return measured;
  } finally { rmSync(config, { recursive: true, force: true }); }
};

/** Public doc-check entry: findings deliberately exclude document text and CLI output. */
export function checkOfficeRolloutDoc(text: string, help: HelpRunner = isolatedHelp): OfficeDocFinding[] {
  const findings: OfficeDocFinding[] = lintDoc(basename(officeManual), { text }).map(row => ({ kind: row.rule }));
  for (const [index, line] of text.split('\n').entries()) {
    if (/(?:\b(?:customer|tenant|hostname|computername)\s*[:=]\s*["']?[^\s<$]|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[a-z0-9-]+\.(?:invalid|local|internal|com|net|org)\b|https?:\/\/|(?:--host|-ComputerName)\s+["']?[a-z0-9])/i.test(line)) {
      findings.push({ kind: 'private-literal', line: index + 1 });
    }
  }
  for (const heading of ['S —', 'C —', 'Q —', 'A —', 'Prepare JEA endpoint', 'Prepare org vault and targets file',
    'Run', 'Read progress', 'Retry', 'Receipt', 'Real-machine runbook: virtual office carrier']) {
    if (!text.split('\n').some(line => /^#{2,3} /.test(line) && line.slice(line.indexOf(' ') + 1).startsWith(heading))) {
      findings.push({ kind: 'missing-section' });
    }
  }
  const commands = extractElanousCommands(officeManual, text);
  if (!commands.length) findings.push({ kind: 'missing-commands' });
  // Fail closed on unsupported fenced commands rather than silently skipping them.
  for (const block of text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) {
    for (const line of block[1]!.split('\n').map(row => row.trim()).filter(Boolean)) {
      if (!line.startsWith('#') && !/^elanous\s+/.test(line)) findings.push({ kind: 'unchecked-command' });
    }
  }
  findings.push(...checkCommands(commands, help).map(row => ({ kind: row.kind, line: row.ref.line })));
  return findings;
}

if (import.meta.main) {
  const text = readFileSync(resolve(process.argv[2] ?? join(root, officeManual)), 'utf8');
  const findings = checkOfficeRolloutDoc(text);
  console.log(JSON.stringify({ ok: findings.length === 0, findings }));
  process.exitCode = findings.length ? 1 : 0;
}
