import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import type { LLMProvider } from '../llm.js';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import { dispatchEdit } from '../skills/tools/edit.js';
import { runCoreTurn } from './run-core-turn.js';
import {
  isSensitiveToolName,
  loadToolCallRepairPolicy,
  normalizeToolName,
  parseToolCallRepairPolicy,
  resolveToolCallRepair,
  suggestClosestEditSnippet,
  tokenizeToolName,
} from './tool-call-repair.js';

interface LoggedEvent {
  readonly category: string;
  readonly event: string;
  readonly data: unknown;
}

const KNOWN_TOOLS = [
  'Read',
  'Glob',
  'Grep',
  'WebSearch',
  'WebFetch',
  'ListFiles',
  'Bash',
  'Edit',
  'Write',
  'SecretGet',
  'DeleteBranch',
] as const;

describe('HARNESS-TOOL-CALL-REPAIR', () => {
  test('loads declarative YAML policy and validates required fields', () => {
    const policy = loadToolCallRepairPolicy();
    expect(Number.isInteger(policy.maxAutoRepairDistance)).toBe(true);
    expect(Number.isInteger(policy.maxSuggestionDistance)).toBe(true);
    expect(Number.isInteger(policy.maxSuggestions)).toBe(true);
    expect(policy.namespacePrefixes.includes('functions.')).toBe(true);
    expect(policy.sensitiveExactNames.includes('bash')).toBe(true);
    expect(() => parseToolCallRepairPolicy(null)).toThrow();
    expect(() => parseToolCallRepairPolicy({})).toThrow();
  });

  test('normalizes case, _/-, CamelCase, and namespace prefixes to repair unique read-only tools', () => {
    expect(tokenizeToolName('functions.web_search')).toEqual(['web', 'search']);
    expect(normalizeToolName('mcp__core__list-files')).toBe('listfiles');

    const byCase = resolveToolCallRepair('web_search', KNOWN_TOOLS);
    expect(byCase).toEqual({
      kind: 'repaired',
      originalName: 'web_search',
      repairedName: 'WebSearch',
      strategy: 'normalized',
      distance: 0,
    });

    const byPrefix = resolveToolCallRepair('functions.list-files', KNOWN_TOOLS);
    expect(byPrefix).toEqual({
      kind: 'repaired',
      originalName: 'functions.list-files',
      repairedName: 'ListFiles',
      strategy: 'normalized',
      distance: 0,
    });

    const byMcpPrefix = resolveToolCallRepair('mcp__docs__WebFetch', KNOWN_TOOLS);
    expect(byMcpPrefix).toEqual({
      kind: 'repaired',
      originalName: 'mcp__docs__WebFetch',
      repairedName: 'WebFetch',
      strategy: 'normalized',
      distance: 0,
    });

    const byFuzzy = resolveToolCallRepair('WebSerch', KNOWN_TOOLS);
    expect(byFuzzy.kind).toBe('repaired');
    if (byFuzzy.kind === 'repaired') {
      expect(byFuzzy.repairedName).toBe('WebSearch');
      expect(byFuzzy.strategy).toBe('fuzzy');
    }
  });

  test('refuses auto-repair for destructive and credential tools (suggests only, zero execution)', () => {
    expect(isSensitiveToolName('Bash')).toBe(true);
    expect(isSensitiveToolName('Edit')).toBe(true);
    expect(isSensitiveToolName('SecretGet')).toBe(true);
    expect(isSensitiveToolName('DeleteBranch')).toBe(true);
    expect(isSensitiveToolName('WebSearch')).toBe(false);

    for (const [typo, expected] of [
      ['bash', 'Bash'],
      ['functions.edit', 'Edit'],
      ['secret_get', 'SecretGet'],
      ['delete-branch', 'DeleteBranch'],
    ] as const) {
      const outcome = resolveToolCallRepair(typo, KNOWN_TOOLS);
      expect(outcome.kind).toBe('blocked-sensitive');
      if (outcome.kind === 'blocked-sensitive') {
        expect(outcome.candidates).toEqual([expected]);
        expect(outcome.message).toContain('Did you mean');
        expect(outcome.message).toContain(expected);
      }
    }
  });

  test('refuses execution when multiple candidates tie or distance is too far, returning Did you mean', () => {
    const ambiguous = resolveToolCallRepair('get_item', ['getItem', 'get_item_v1', 'Get-Item']);
    expect(ambiguous.kind).toBe('ambiguous');
    if (ambiguous.kind === 'ambiguous') {
      expect(ambiguous.candidates).toEqual(['getItem', 'Get-Item']);
      expect(ambiguous.message).toContain('Did you mean');
    }

    const fuzzyAmbiguous = resolveToolCallRepair('ListItem', ['ListItems', 'ListItemz']);
    expect(fuzzyAmbiguous.kind).toBe('ambiguous');
    if (fuzzyAmbiguous.kind === 'ambiguous') {
      expect(fuzzyAmbiguous.message).toContain('Did you mean');
    }

    const farUnknown = resolveToolCallRepair('CompletelyNonExistentToolXYZ', KNOWN_TOOLS);
    expect(farUnknown.kind).toBe('unknown');
    if (farUnknown.kind === 'unknown') {
      expect(farUnknown.candidates).toEqual([]);
      expect(farUnknown.message).toContain('Unknown tool');
    }
  });

  test('suggests closest edit snippet when old_string mismatches without modifying file', async () => {
    const sample = [
      'export function alpha() {',
      '  return "first";',
      '}',
      '',
      'export function calculateTotal(items: number[]) {',
      '  const subtotal = items.reduce((a, b) => a + b, 0);',
      '  return subtotal;',
      '}',
    ].join('\n');

    const suggestion = suggestClosestEditSnippet(
      sample,
      'export function calculateTotal(items: number[]) {\n  const sub = items.reduce((a, b) => a + b, 0);',
    );
    expect(suggestion.found).toBe(true);
    if (suggestion.found) {
      expect(suggestion.startLine).toBe(5);
      expect(suggestion.endLine).toBe(6);
      expect(suggestion.snippet).toContain('calculateTotal');
    }

    const unrelated = suggestClosestEditSnippet(sample, 'zzzzzz_completely_unrelated_999999');
    expect(unrelated.found).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), 'edit-repair-hint-'));
    try {
      const targetFile = join(dir, 'sample.ts');
      writeFileSync(targetFile, sample, 'utf8');
      let thrownMessage = '';
      try {
        await dispatchEdit({
          file_path: targetFile,
          old_string: 'export function calculateTotal(items: number[]) {\n  const sub = items.reduce((a, b) => a + b, 0);',
          new_string: 'export function calculateTotal() { return 0; }',
        });
      } catch (err) {
        thrownMessage = err instanceof Error ? err.message : String(err);
      }
      expect(thrownMessage).toContain('old_string not found');
      expect(thrownMessage).toContain('Closest match');
      expect(thrownMessage).toContain('calculateTotal');
      expect(readFileSync(targetFile, 'utf8')).toBe(sample);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('runCoreTurn auto-repairs unique read-only tool call with tool.name.repaired event and blocks sensitive typo with 0 executions', async () => {
    const runProbe = async (requestedTool: string, tools: LLMToolSpec[]) => {
      const sessionId = `repair-probe-${randomUUID().replaceAll('-', '')}`;
      const events: LoggedEvent[] = [];
      const dispatched: string[] = [];
      const originalLog = debug.log;
      const isoDir = mkdtempSync(join(tmpdir(), 'repair-turn-cfg-'));
      const savedOverride = getElanousConfigDirOverride();
      setElanousConfigDir(isoDir);

      let emittedToolCall = false;
      const provider: LLMProvider = {
        name: 'repair-fake',
        defaultModel: 'repair-fake',
        available: () => true,
        async *chat() {
          yield 'unused';
        },
        async *streamChat() {
          if (!emittedToolCall) {
            emittedToolCall = true;
            yield { type: 'tool_call' as const, id: 'tc_repair_1', name: requestedTool, args: {} };
          }
          yield { type: 'text' as const, delta: 'done' };
        },
      };

      const controller = new AbortController();
      try {
        (debug as { log: (category: string, event: string, data?: unknown) => void }).log =
          (category, event, data) => {
            if (category === 'tool') events.push({ category, event, data });
            try {
              originalLog.call(debug, category, event, data);
            } catch { /* ignore */ }
          };

        await runCoreTurn({
          sessionId,
          messages: [{ role: 'user', content: 'Run tool probe' }],
          tools,
          initialProvider: provider,
          signal: controller.signal,
          dispatchTool: async (name) => {
            dispatched.push(name);
            return { ok: true, tool: name };
          },
        });
      } finally {
        try {
          (debug as { log: unknown }).log = originalLog;
        } catch { /* ignore */ }
        if (savedOverride === undefined) resetElanousConfigDir();
        else setElanousConfigDir(savedOverride);
        rmSync(isoDir, { recursive: true, force: true });
      }

      return { events, dispatched };
    };

    const specs: LLMToolSpec[] = [
      { name: 'ListFiles', description: 'list files', parameters: { type: 'object', properties: {}, required: [] } },
      { name: 'Bash', description: 'run bash', parameters: { type: 'object', properties: {}, required: [] } },
    ];

    const repaired = await runProbe('functions.list_files', specs);
    expect(repaired.dispatched).toEqual(['ListFiles']);
    const repairedEvent = repaired.events.find((e) => e.event === 'tool.name.repaired');
    expect(repairedEvent).toBeDefined();
    expect(repairedEvent?.data).toMatchObject({
      originalName: 'functions.list_files',
      repairedName: 'ListFiles',
    });

    const blocked = await runProbe('bash', specs);
    expect(blocked.dispatched).toEqual([]);
    const refusedEvent = blocked.events.find((e) => e.event === 'tool.name.repair-refused');
    expect(refusedEvent).toBeDefined();
    expect(refusedEvent?.data).toMatchObject({
      originalName: 'bash',
      kind: 'blocked-sensitive',
    });
  });
});
