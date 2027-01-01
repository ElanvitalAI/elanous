import { fileURLToPath } from 'node:url';
import { readFileSync, readdirSync } from 'node:fs';
import { checkArchitectureDocument } from '../../../graph-runner/app-build/architecture-check.js';
import { extractMermaidBlocks, parseMermaidBlocks } from '../../../graph-runner/app-build/mermaid-parse.js';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-ARCH-JSON-REST-U1',
  title: 'Booking planning asks for the flow and screens',
  async run(ctx) {
    const prompts: string[] = [];
    const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
      prompts.push(prompt);
      const value = prompt.includes('Stage: assumptions.')
        ? { assumptions: [{ statement: 'assumed: Use local SQLite.', source: 'assumed' }] }
        : {};
      return { text: JSON.stringify(value), provider: 'fake', model: 'fake' };
    } });
    await runGraph(fileURLToPath(new URL('../../../../plugins/elanous-app-build/graph/app-build-plan.yaml', import.meta.url)), {
      input: { ask: 'Build a booking app for people with a link, records, no payment, only while on.' },
      verifiedOwnerId: 'sim-booking-owner', quiet: true,
      deps: { root: join(ctx.universeRoot, 'booking-plan'), capabilityProviders: registry },
    });
    const prompt = prompts.find(p => p.includes('Stage: architecture.')) ?? '';
    const required = [
      'Specify the end-to-end user flow, every required screen and its actions, navigation, loading, empty and error states.',
      'Connect each screen action to the API it uses.',
      'Describe entities, primary/foreign keys, constraints, and relationships.',
      'Describe HTTP methods, paths, request/response schemas, status/error codes, and authorization.',
    ];
    const missing = required.filter(item => !prompt.includes(item));
    const markdown = readFileSync(fileURLToPath(new URL('../../../../docs/conductor/DEFAULT-BOOKING-IMPLEMENTATION-PLAN.md', import.meta.url)), 'utf8');
    const keys = ['context', 'dataModel', 'api', 'sequences', 'deployment', 'security', 'tradeOffs', 'operations'];
    const sections = Object.fromEntries(keys.map(key => [key, markdown.split(`## ${key} — `)[1]?.split('\n## ')[0] ?? '']));
    const files = readdirSync(fileURLToPath(new URL('../../../../docs/conductor/', import.meta.url)));
    const checked = checkArchitectureDocument({ markdown, sections, files });
    const diagrams = await parseMermaidBlocks(extractMermaidBlocks(markdown));
    const documentChecks = [
      'The owner starts the app locally', 'A successful booking shows a private cancellation link',
      '**Visitor availability (`/b/{accessToken}`):**', '**Confirmation (`/confirmation`):**',
      '**Cancellation (`/c/{cancelToken}`):**', '**Owner sign-in (`/owner/login`):**', '**Owner slots (`/owner`):**',
      '`slot`:', '`booking`:', '`request_dedup`:', 'partial unique index',
      'GET `/api/availability`', 'POST `/api/bookings`', 'GET `/api/cancellations/current`',
      'POST `/api/cancellations/current`', 'POST `/api/owner/session`', 'POST `/api/owner/logout`',
      'GET `/api/owner/slots`', 'POST `/api/owner/slots`', 'DELETE `/api/owner/slots/{id}`',
      'POST `/api/owner/bookings/{id}/cancel`', 'BEGIN IMMEDIATE', 'no payment',
      'No container, queue, cache, replica, payment processor or external database.',
    ];
    missing.push(...documentChecks.filter(item => !markdown.includes(item)));
    if (!checked.ok) missing.push(`architecture check: ${JSON.stringify(checked.issues)}`);
    if (diagrams.length) missing.push(`diagram errors: ${JSON.stringify(diagrams)}`);
    ctx.recorder.event('booking-planning-prompt', { architectureReached: !!prompt, missing });
    return missing.length ? { ok: false, reason: 'booking plan incomplete', diff: missing.join(' | ') } : { ok: true };
  },
}];
