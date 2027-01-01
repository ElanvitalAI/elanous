// GOAL-SHARED-RED-061544CFEB76B7D81D4C28E8-PROOF — Authenticated HTTP and chat runtime return the same JSON from isolated release, decision, seat and context ledgers
import { deepStrictEqual } from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { buildCoreTools } from '../../../domains/core-tools.js';
import { openSurfaceEventsDb } from '../../../domains/surface-events.js';
import {
  getElanousConfigDirOverride,
  getElanousConfigDirOverrideSource,
  resetElanousConfigDir,
  setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { recordExternalEvent } from '../../../context-bus/external-events.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { devVersion } from '../../../release-loop/checklist.js';
import { add } from '../../../release-loop/feature-store.js';
import { seatLedgerPath } from '../../../seat-loop/seat-loop.js';
import { SELF_COGNITION_RUNTIMES } from '../../../tool-runtime/self-cognition-runtimes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const AT = '2026-10-03T04:00:00.000Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SHARED-RED-061544CFEB76B7D81D4C28E8-PROOF',
    title: 'Authenticated HTTP and chat runtime return the same JSON from isolated release, decision, seat and context ledgers',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'isolated-ledgers');
      mkdirSync(root, { recursive: true });
      const prevConfigEnv = process.env.ELANOUS_CONFIG_DIR;
      const prevStateEnv = process.env.ELANOUS_STATE_DIR;
      const prevConfigOverride = getElanousConfigDirOverride();
      const prevConfigSource = getElanousConfigDirOverrideSource();

      process.env.ELANOUS_CONFIG_DIR = root;
      process.env.ELANOUS_STATE_DIR = root;
      setElanousConfigDir(root);

      try {
        const version = devVersion().replace(/-.*$/, '');
        add(version, { id: 'K6', title: 'Context door', status: 'red', updatedAt: AT, updatedBy: 'TC' });
        add(version, { id: 'K7', title: 'Unrelated feature', status: 'yellow', updatedAt: AT, updatedBy: 'TC' });

        const ledger = new DecisionLedger({
          stateDir: root,
          resolveVersion: () => ({ released: version, dev: version, codename: version }),
        });
        ledger.raise({
          title: 'K6 decision',
          category: 'scope',
          scqa: { s: 'release', c: 'approve' },
          options: [
            { key: 'a', label: 'Yes', consequence: 'go' },
            { key: 'b', label: 'No', consequence: 'wait' },
          ],
          recommendation: { skipped: true, reason: 'owner' },
          raisedBy: { agent: 'TC' },
          raisedAt: AT,
        });

        const now = new Date();
        const seatPath = seatLedgerPath('TC', root, now);
        mkdirSync(join(root, 'seat-loop', 'TC'), { recursive: true });
        writeFileSync(
          seatPath,
          [
            { seat: 'TC', at: now.toISOString(), status: 'shadow', item: { source: 'checklist', id: 'K6', title: 'Context door', text: 'PRIVATE CHAT' } },
            { seat: 'TC', at: now.toISOString(), status: 'shadow', item: { source: 'checklist', id: 'K7', title: 'Other', text: 'PRIVATE CHAT' } },
          ].map(row => JSON.stringify(row)).join('\n') + '\n',
        );

        const db = openSurfaceEventsDb();
        try {
          recordExternalEvent(
            {
              origin: 'claude-code',
              kind: 'guide-changed',
              summary: 'K6 guide changed\nPRIVATE CHAT',
              source: 'https://example.org/guide',
            },
            { db },
          );
        } finally {
          db.close();
        }

        const runtime = SELF_COGNITION_RUNTIMES.find(tool => tool.id === 'context_now');
        if (!runtime || runtime.spec.name !== 'context_now') {
          return simWorldFailure('context_now runtime missing', 'runtime-missing');
        }
        const core = buildCoreTools();
        if (!core.names.has('context_now')) {
          return simWorldFailure('core tools missing context_now', 'core-tool-missing');
        }

        const request = (headers?: HeadersInit) => new Request('http://localhost/v1/context/now?topic=K6', { headers });
        const opts = { metaApi: { bearerToken: 'owner-token' } } as Parameters<typeof routeRequest>[1];
        const runHttp = (req: Request) => routeRequest(
          req,
          opts,
          { requestIP: () => ({ address: '198.51.100.1' }) } as unknown as Parameters<typeof routeRequest>[2],
          null,
          createDevProxyRuntimeRef(),
        );

        const denied = await runHttp(request());
        if (denied?.status !== 401) {
          return simWorldFailure(`expected 401 for unauthenticated request, got ${denied?.status}`, 'auth-required');
        }
        const deniedBody = await denied.json();
        deepStrictEqual(deniedBody, { error: 'unauthorized' });

        const wrongToken = await runHttp(request({ authorization: 'Bearer wrong-token' }));
        if (wrongToken?.status !== 401) {
          return simWorldFailure(`expected 401 for wrong bearer token, got ${wrongToken?.status}`, 'auth-wrong-token');
        }

        const response = await runHttp(request({ authorization: 'Bearer owner-token' }));
        if (response?.status !== 200) {
          return simWorldFailure(`expected 200 for authenticated request, got ${response?.status}`, 'auth-ok');
        }

        const http = await response.json() as {
          at?: string;
          audience?: string;
          hiddenCount?: number;
          facts: Array<{ kind: string; id?: string; source: string }>;
          events: Array<{ source: string }>;
          guide: string[];
        };
        const chat = await runtime.run({ topic: 'K6' }, { surface: 'skill' }) as Record<string, unknown>;
        const dispatched = await core.dispatch('context_now', { topic: 'K6' }) as Record<string, unknown>;

        // Normalize `at` only if the wall clock crossed a minute boundary between sequential calls.
        const normAt = typeof http.at === 'string' && typeof chat.at === 'string' && http.at !== chat.at
          && Math.abs(Date.parse(http.at) - Date.parse(chat.at)) <= 60_000
          ? http.at
          : undefined;
        const httpCmp = normAt ? { ...http, at: normAt } : http;
        const chatCmp = normAt ? { ...chat, at: normAt } : chat;
        const dispatchedCmp = normAt ? { ...dispatched, at: normAt } : dispatched;

        deepStrictEqual(httpCmp, { ...chatCmp, audience: 'operator', hiddenCount: 0 });
        deepStrictEqual(dispatchedCmp, chatCmp);
        deepStrictEqual(http.facts.map(fact => fact.kind), ['cell', 'seat']);

        if (http.events.length !== 1 || http.guide.length !== 1 || !http.guide[0]?.includes('https://example.org/guide')) {
          return simWorldFailure('expected 1 event and 1 guide entry with source URL', 'events-guide');
        }

        const unfiltered = await runtime.run({}, { surface: 'skill' }) as { facts: Array<{ kind: string; id?: string }> };
        const hasDecision = unfiltered.facts.some(fact => fact.kind === 'decision' && typeof fact.id === 'string' && fact.id.length > 0);
        if (!hasDecision) {
          return simWorldFailure('unfiltered chat runtime output missing decision fact', 'decision-ledger');
        }

        if (JSON.stringify(http).includes('PRIVATE CHAT')) {
          return simWorldFailure('PRIVATE CHAT leaked into response JSON', 'ledger-isolation');
        }

        const allHaveSource = [...http.facts, ...http.events].every(line => Boolean(line.source));
        if (!allHaveSource) {
          return simWorldFailure('every fact and event must include a non-empty source', 'source-attribution');
        }

        ctx.recorder.event('context_now.parity', {
          httpStatus: response.status,
          factKinds: http.facts.map(f => f.kind),
          eventCount: http.events.length,
          guideCount: http.guide.length,
          unfilteredDecisionPresent: hasDecision,
          noPrivateLeak: true,
        });
        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 4 });
        return { ok: true };
      } finally {
        if (prevConfigOverride !== undefined) setElanousConfigDir(prevConfigOverride, prevConfigSource);
        else resetElanousConfigDir();
        if (prevConfigEnv === undefined) delete process.env.ELANOUS_CONFIG_DIR;
        else process.env.ELANOUS_CONFIG_DIR = prevConfigEnv;
        if (prevStateEnv === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevStateEnv;
      }
    },
  },
];
