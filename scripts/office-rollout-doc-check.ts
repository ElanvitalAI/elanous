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
  const lines = text.split('\n');
  for (const [index, line] of lines.entries()) {
    if (/(?:\b(?:customer|tenant|hostname|computername|organization|client|company)\s*[:=]\s*["']?[^\s<$]|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[a-z0-9-]+\.(?:invalid|local|internal|corp|lan|home|arpa|test|com|net|org|io|dev|kr|jp|uk|de|fr)\b|https?:\/\/|\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b|\\\\[a-z0-9.-]+\\[^\s]+|(?:--host|-ComputerName)\s+["']?[a-z0-9])/i.test(line)
      || /\b(?:customer|Customer|tenant|Tenant|client|Client|company|Company)\s+(?=[A-Z][A-Za-z0-9]{1,})/.test(line)) {
      findings.push({ kind: 'private-literal', line: index + 1 });
    }
  }
  for (const heading of ['S —', 'C —', 'Q —', 'A —', 'Prepare JEA endpoint', 'Prepare org vault and targets file',
    'Run', 'Read progress', 'Retry', 'Receipt', 'Real-machine runbook: virtual office carrier']) {
    if (!lines.some(line => /^#{2,3} /.test(line) && line.slice(line.indexOf(' ') + 1).startsWith(heading))) {
      findings.push({ kind: 'missing-section' });
    }
  }
  const commands = extractElanousCommands(officeManual, text);
  if (!commands.length) findings.push({ kind: 'missing-commands' });
  // Fail closed on unsupported or malformed CLI invocations rather than silently skipping them.
  const cliPrefix = /^(?:(?:\$\s+|>\s+|sudo\s+|[A-Za-z_][A-Za-z0-9_]*=\S+\s+))*(?:bun bin\/elanous\.mjs|elanous)(?:\s|$)/;
  let inFence = false;
  for (const [index, raw] of lines.entries()) {
    const lineNo = index + 1;
    if (/^\s*(```|~~~)/.test(raw)) { inFence = !inFence; continue; }
    if (inFence) {
      const cleaned = raw.replace(/#.*$/, '').trim();
      if (!cleaned) continue;
      for (const seg of cleaned.split(/&&|\|\||;|\|/)) {
        const trimmed = seg.trim();
        if (!trimmed) continue;
        if (!cliPrefix.test(trimmed)) findings.push({ kind: 'unchecked-command', line: lineNo });
        else if (extractElanousCommands(officeManual, `\`\`\`sh\n${trimmed}\n\`\`\``).length === 0) findings.push({ kind: 'unknown-command', line: lineNo });
      }
    } else {
      for (const match of raw.matchAll(/`((?:bun bin\/elanous\.mjs|elanous)(?:\s[^`]*)?)`/g)) {
        for (const seg of match[1]!.split(/&&|\|\||;|\|/)) {
          const trimmed = seg.trim();
          if (cliPrefix.test(trimmed) && extractElanousCommands(officeManual, `\`${trimmed}\``).length === 0) {
            findings.push({ kind: 'unknown-command', line: lineNo });
          }
        }
      }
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
