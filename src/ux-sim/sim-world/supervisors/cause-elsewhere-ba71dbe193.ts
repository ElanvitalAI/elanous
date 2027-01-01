import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { START_TOOLS } from '../../../acp/coding-agent-ask.js';
import { OPEN_ASKED, OPEN_TOLD } from '../../../acp/open-tool-ask.js';
import { requiresAcpToolApproval } from '../../../acp/tool-approval.js';
import { NOT_ASKED } from '../../../acp/tool-reach.js';
import { toolSurface, ToolSafetyError } from '../../../boot/daemon-tools/index.js';
import {
  _resetWebSearchProvidersForTests,
  addWebSearchProviderFirst,
  type WebSearchQuery,
} from '../../../web-search/index.js';
import type { SimWorldScenario } from '../types.js';

const EXPECTED_READONLY = [
  'Read',
  'Grep',
  'WebSearch',
  'Plan',
  'MarkStepDone',
  'NotesSearch',
  'NotesRead',
  'PlacesNear',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-BA71DBE193',
  title: 'PlacesNear has an unasked read classification, readonly surface entry, and valid dispatch result',
  async run(ctx) {
    // C1: unasked read classification + readonly catalog + mcp-bridge.test.ts expectation
    if (NOT_ASKED.PlacesNear !== 'reads nearby places') {
      return { ok: false, diff: 'PlacesNear read classification missing' };
    }
    if (requiresAcpToolApproval('PlacesNear') !== false) {
      return { ok: false, diff: 'PlacesNear unexpectedly requires approval' };
    }

    const readonlySurface = toolSurface('readonly');
    const readonlyNames = readonlySurface.specs.map((spec) => spec.name);
    if (JSON.stringify(readonlyNames) !== JSON.stringify(EXPECTED_READONLY)) {
      return { ok: false, diff: `readonly catalog mismatch: ${readonlyNames.join(', ')}` };
    }
    if (!toolSurface('chat').specs.some((spec) => spec.name === 'PlacesNear')) {
      return { ok: false, diff: 'chat surface missing PlacesNear' };
    }

    const mcpBridgeTest = readFileSync(
      join(import.meta.dir, '../../../boot/daemon-tools/mcp-bridge.test.ts'),
      'utf8',
    );
    const readonlyExpectMatch = mcpBridgeTest.match(
      /expect\(toolSurface\('readonly'\)\.specs\.map\(\(spec\) => spec\.name\)\)\.toEqual\(\[([\s\S]*?)\]\)/,
    );
    if (!readonlyExpectMatch || !readonlyExpectMatch[1].includes("'PlacesNear'")) {
      return { ok: false, diff: 'mcp-bridge.test.ts readonly catalog expectation missing PlacesNear' };
    }

    // E1: all other uses of src/acp/tool-reach.ts stay intact
    const webtermNames = toolSurface('webterm').specs
      .map((spec) => spec.name)
      .filter((name) => !name.includes('__') && !/^(desktop|companion)_browser_/.test(name));
    const missingFromNotAsked = webtermNames.filter(
      (name) => !requiresAcpToolApproval(name) && !(typeof NOT_ASKED[name] === 'string' && NOT_ASKED[name].trim()),
    );
    const wrongStarts = [...START_TOOLS].filter((name) => !NOT_ASKED[name]?.startsWith('asked in the chat'));
    const wrongAsked = [...OPEN_ASKED].filter((name) => !NOT_ASKED[name]?.startsWith('asked in the owner chat'));
    const wrongTold = [...OPEN_TOLD].filter((name) => !NOT_ASKED[name]?.includes('told in one line'));
    if (
      NOT_ASKED.Read !== 'reads a file'
      || requiresAcpToolApproval('Edit') !== true
      || missingFromNotAsked.length > 0
      || wrongStarts.length > 0
      || wrongAsked.length > 0
      || wrongTold.length > 0
    ) {
      return {
        ok: false,
        diff: `tool-reach classification drift: ${[...missingFromNotAsked, ...wrongStarts, ...wrongAsked, ...wrongTold].join(', ')}`,
      };
    }

    // U1: shipped entry rejects empty query and returns real PlacesNear results for a valid request
    let rejectedEmpty = false;
    try {
      await readonlySurface.dispatch(
        'PlacesNear',
        { query: '' },
        { cwd: ctx.universeRoot, signal: new AbortController().signal },
      );
    } catch (err) {
      if (err instanceof ToolSafetyError && err.kind === 'path-traversal' && err.message.includes('query is required')) {
        rejectedEmpty = true;
      } else {
        return { ok: false, diff: `unexpected PlacesNear dispatch error: ${err instanceof Error ? err.message : String(err)}` };
      }
    }
    if (!rejectedEmpty) {
      return { ok: false, diff: 'PlacesNear empty query did not fail with ToolSafetyError' };
    }

    const seenQueries: WebSearchQuery[] = [];
    _resetWebSearchProvidersForTests(false);
    addWebSearchProviderFirst({
      id: 'exa',
      displayName: 'Fake Exa',
      available: () => true,
      async search(q) {
        seenQueries.push(q);
        return {
          providerName: 'Fake Exa',
          durationMs: 0,
          hits: [{
            url: 'https://example.test/pharmacy',
            title: 'Central Pharmacy',
            snippet: 'Open 24h',
          }],
        };
      },
    });
    try {
      const dispatchedResult = await readonlySurface.dispatch(
        'PlacesNear',
        { query: 'pharmacy', near: 'Gangnam Station', limit: 2 },
        { cwd: ctx.universeRoot, signal: new AbortController().signal },
      ) as {
        query: string;
        near?: string;
        providerName: string;
        places: Array<{ name: string; url: string; snippet?: string }>;
        numPlaces: number;
      };
      if (
        seenQueries.length !== 1
        || seenQueries[0]?.query !== 'pharmacy near Gangnam Station'
        || seenQueries[0]?.limit !== 2
        || dispatchedResult.query !== 'pharmacy'
        || dispatchedResult.near !== 'Gangnam Station'
        || dispatchedResult.providerName !== 'Fake Exa'
        || dispatchedResult.numPlaces !== 1
        || dispatchedResult.places[0]?.name !== 'Central Pharmacy'
      ) {
        return { ok: false, diff: `unexpected PlacesNear dispatch result: ${JSON.stringify(dispatchedResult)}` };
      }
    } finally {
      _resetWebSearchProvidersForTests(true);
    }

    return { ok: true };
  },
}];
