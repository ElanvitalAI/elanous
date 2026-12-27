// SEC4-PATHS-RELAX (대표 11-27 12:5x) — security-4 paths come from graphs/policies/security4-paths.yaml; land-graph-cli is out.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSecurity4Paths, parseSecurity4Policy, SECURITY4_FALLBACK, security4Hits, security4PolicyPath } from './done-when.js';

describe('SEC4-PATHS-RELAX — security-4 policy YAML', () => {
  test('repo policy: land-graph-cli.ts change → no security-4 hit; src/oauth/x.ts → auth hit', () => {
    const table = loadSecurity4Paths(security4PolicyPath());
    expect(table).not.toBe(SECURITY4_FALLBACK);
    expect(security4Hits(['src/cli/land-graph-cli.ts'], table)).toEqual([]);
    expect(security4Hits(['src/oauth/x.ts'], table)).toEqual(['auth:src/oauth/x.ts']);
    expect(security4Hits(['src/cli/land-graph-cli.ts'])).toEqual([]);
    expect(security4Hits(['src/oauth/x.ts'])).toEqual(['auth:src/oauth/x.ts']);
    expect(security4Hits(['seat-state/OP/tools/op-direct-land-v2.sh'], table)).toEqual(['auth:seat-state/OP/tools/op-direct-land-v2.sh']);
  });

  test('SEC4-AUTH-NOT-AUTHOR: author*/authoring* paths are not auth · authorize/auth-* still are', () => {
    const table = loadSecurity4Paths(security4PolicyPath());
    for (const t of [table, SECURITY4_FALLBACK]) {
      expect(security4Hits(['src/graph-v2/author/author.ts', 'src/graph-v2/author/runtime-lint.ts', 'src/kit/authoring-llm/index.ts', 'src/x/authority.ts'], t)).toEqual([]);
      expect(security4Hits(['src/x/authorize.ts', 'src/x/authorization/y.ts', 'src/x/auth-token.ts', 'src/x/login-flow.ts'], t))
        .toEqual(['auth:src/x/authorize.ts', 'auth:src/x/authorization/y.ts', 'auth:src/x/auth-token.ts', 'auth:src/x/login-flow.ts']);
    }
  });

  test('SEC4-KEY-CODE-BY-PLACE: code that takes or hands on a key is «secret» by its place · its neighbours are not', () => {
    const files = ['src/onboarding/provider-tool-wiring.ts', 'src/cli/ai-connect-cli.ts', 'src/onboarding/ai-connect.ts', 'src/onboarding/key-setup.ts',
      'src/onboarding/subscription-sign-in.ts', 'src/cli/vault-owner.ts', 'src/nexus/api/vault-api.ts', 'src/setup/service-key-catalog.ts', 'apps/desktop/src/vault-cli.ts'];
    for (const t of [loadSecurity4Paths(security4PolicyPath()), SECURITY4_FALLBACK]) {
      expect(security4Hits(files, t)).toEqual(files.map((f) => `secret:${f}`));
      expect(security4Hits(['src/onboarding/progress.ts', 'src/onboarding/help/index.ts', 'src/chat/input-text-key.ts', 'src/onboarding/ai-connect.test.ts'], t)).toEqual([]);
    }
  });

  test('editing the policy YAML changes the classification', () => {
    const relaxed = parseSecurity4Policy("version: 1\npaths:\n  - cls: secret\n    re: '^src/secret/'\n");
    expect(security4Hits(['src/oauth/x.ts', 'src/secret/k.ts'], relaxed)).toEqual(['secret:src/secret/k.ts']);
    const strict = parseSecurity4Policy("version: 1\npaths:\n  - cls: auth\n    re: '^src/cli/land-graph-cli\\.ts$'\n");
    expect(security4Hits(['src/cli/land-graph-cli.ts'], strict)).toEqual(['auth:src/cli/land-graph-cli.ts']);
  });

  test('missing or malformed policy → built-in fallback (same relaxed list)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sec4-'));
    expect(loadSecurity4Paths(join(dir, 'none.yaml'))).toBe(SECURITY4_FALLBACK);
    writeFileSync(join(dir, 'bad.yaml'), "paths:\n  - cls: nuclear\n    re: 'x'\n");
    expect(loadSecurity4Paths(join(dir, 'bad.yaml'))).toBe(SECURITY4_FALLBACK);
    expect(security4Hits(['src/cli/land-graph-cli.ts', 'src/oauth/x.ts'], SECURITY4_FALLBACK)).toEqual(['auth:src/oauth/x.ts']);
  });
});
