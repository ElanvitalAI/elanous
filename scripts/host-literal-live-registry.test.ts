import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readWorldActors } from '../src/kit/resource-facts/facts.js';
import { countHostNames } from './ci-host-path-literal-gate.js';
import { maskHostPathComments } from './host-path-comments.js';

test('PowerShell comment masking preserves URL code and hides line and block comments', () => {
  const text = 'Invoke-WebRequest https://violet-node/health # azure-node\n<# violet-node #>\n';
  const masked = maskHostPathComments(text, 'deploy.ps1');
  expect(masked.includes('https://violet-node/health')).toBe(true);
  expect(masked.includes('azure-node')).toBe(false);
  expect(masked.match(/violet-node/g)).toHaveLength(1);
  expect(masked.length).toBe(text.length);
});

test('counts a host registered only in the live world ledger', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-literal-live-'));
  const prior = process.env.RESOURCE_FACTS_LEDGER;
  try {
    const ledger = join(root, 'ledger.jsonl');
    writeFileSync(ledger, [
      { event: 'world-actor', at: '2026-12-29T00:00:00.000Z', by: 'GUARDIAN', actor: {
        id: 'host:violet-node', kind: 'host', mode: 'owner', registered: true, host: 'violet-node', declaredState: 'live', meta: { registryState: 'active' },
      } },
      { event: 'world-actor', at: '2026-12-29T00:00:00.000Z', by: 'GUARDIAN', actor: {
        id: 'vm:amber-node', kind: 'vm', mode: 'owner', registered: true, host: 'amber-node', declaredState: 'live', meta: { registryState: 'active' },
      } },
      { event: 'world-actor', at: '2026-12-29T00:00:00.000Z', by: 'GUARDIAN', actor: {
        id: 'host:node.example.org', kind: 'host', mode: 'owner', registered: true, host: 'node.example.org', declaredState: 'live', meta: { registryState: 'active' },
      } },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    process.env.RESOURCE_FACTS_LEDGER = ledger;
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src/worker.ts'), "const host = 'violet-node'; const vm = 'amber-node';\n");
    expect(readWorldActors(ledger).actors?.some(actor => actor.host === 'violet-node')).toBe(true);
    expect(countHostNames(repo)).toBe(2);
    writeFileSync(join(repo, 'src/worker.ts'), "const url = 'https://api.violet-node:8443/health'; const other = 'not-violet-node';\n");
    expect(countHostNames(repo)).toBe(1);
    writeFileSync(join(repo, 'src/worker.ts'), "const a = 'node.example.org'; const b = 'nodeXexampleYorg';\n");
    expect(countHostNames(repo)).toBe(1);
  } finally {
    if (prior === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
    else process.env.RESOURCE_FACTS_LEDGER = prior;
    rmSync(root, { recursive: true, force: true });
  }
});

test('counts active cloud-name aliases and excludes retired registry entries', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-alias-'));
  const prior = process.env.RESOURCE_FACTS_LEDGER;
  try {
    const ledger = join(root, 'ledger.jsonl');
    const actor = (host: string, state: string, tags: string[]) => JSON.stringify({ event: 'world-actor', at: '2026-12-29T00:00:00.000Z', by: 'GUARDIAN', actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, declaredState: state === 'active' ? 'live' : 'off', meta: { registryState: state, tags } } });
    writeFileSync(ledger, [actor('violet-node', 'active', ['cloud-name:violet-cloud']), actor('old-node', 'retired', [])].join('\n') + '\n');
    process.env.RESOURCE_FACTS_LEDGER = ledger;
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src/worker.ts'), "const a = 'violet-cloud'; const b = 'old-node';\n");
    expect(countHostNames(repo)).toBe(1);
    writeFileSync(join(repo, 'src/worker.ts'), "const a = 'violet-cloud';\n");
    expect(countHostNames(repo)).toBe(1);
  } finally {
    if (prior === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = prior;
    rmSync(root, { recursive: true, force: true });
  }
});

test('counts a host in an unquoted PowerShell URL without counting comments', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-literal-powershell-'));
  const prior = process.env.RESOURCE_FACTS_LEDGER;
  try {
    const ledger = join(root, 'ledger.jsonl');
    writeFileSync(ledger, '');
    process.env.RESOURCE_FACTS_LEDGER = ledger;
    mkdirSync(join(root, 'scripts'));
    const script = join(root, 'scripts/deploy.ps1');
    writeFileSync(script, 'Invoke-WebRequest https://gcp921:8443/health\n');
    expect(countHostNames(root)).toBe(1);
    writeFileSync(script, '# gcp921\n<#\ngcp921\n#>\n');
    expect(countHostNames(root)).toBe(0);
    writeFileSync(script, 'Write-Output "https://gcp921:8443/health"\n');
    expect(countHostNames(root)).toBe(1);
  } finally {
    if (prior === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
    else process.env.RESOURCE_FACTS_LEDGER = prior;
    rmSync(root, { recursive: true, force: true });
  }
});

test('registry owner determines aliases and lifecycle when host and VM rows overlap', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-row-owner-'));
  const prior = process.env.RESOURCE_FACTS_LEDGER;
  try {
    const ledger = join(root, 'ledger.jsonl');
    const row = (kind: string, host: string, state: string, alias: string, declaredState = 'live') => JSON.stringify({
      event: 'world-actor', at: '2026-12-29T00:00:00.000Z', by: 'GUARDIAN',
      actor: { id: `${kind}:${host}`, kind, mode: 'owner', registered: true, host, declaredState, meta: { registryState: state, tags: [`cloud-name:${alias}`] } },
    });
    writeFileSync(ledger, [
      row('vm', 'old-node', 'active', 'stale-cloud'), row('host', 'old-node', 'retired', 'retired-cloud', 'off'),
      row('vm', 'live_node', 'retired', 'old-alias', 'off'), row('host', 'live_node', 'active', 'current-alias', 'off'),
      row('vm', 'vm-node', 'active', 'vm-cloud'), row('host', 'gone-node', 'removed', 'gone-cloud', 'off'),
    ].join('\n') + '\n');
    process.env.RESOURCE_FACTS_LEDGER = ledger;
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src/worker.ts'), "const a = 'old-node stale-cloud retired-cloud old-alias gone-node gone-cloud';\nconst b = 'live_node current-alias vm-node vm-cloud';\n");
    expect(countHostNames(repo)).toBe(4);
  } finally {
    if (prior === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = prior;
    rmSync(root, { recursive: true, force: true });
  }
});
