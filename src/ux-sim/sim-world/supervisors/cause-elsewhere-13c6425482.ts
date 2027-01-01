// CAUSE-ELSEWHERE-13C6425482 — Publish wrapper forwards request metrics through the shipped adapter.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createAppPublishServerAdapter } from '../../../nexus/apps/app-publish.js';
import { loadNexusAppHost, type NexusAppHost } from '../../../nexus/apps/app-host.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type HostWithRequestMetrics = NexusAppHost & {
  requestMetrics?: (appSlug: string) => unknown;
};

const fail = (reason: string, diff: string) => simWorldFailure(reason, diff);

const existingHostCapabilities = [
  'guardAppRequest', 'setPublicUserSlugResolver', 'registerDynamicService', 'unregisterDynamicService',
  'getManifest', 'setProtection', 'clearProtection', 'protectionStatus', 'issueInvitation',
  'createPerson', 'listPeople', 'removePerson', 'limitSnapshot', 'blockVisitorForDay', 'readNumbers',
  'readRunLogs', 'issueOwnerSession', 'resolveVerifiedOwner', 'resolveVerifiedMemberOwner',
  'databaseBackupStatus', 'restoreDatabaseBackup', 'mountDirectory', 'unmountDirectory',
  'setConceptProofResolver', 'setArchiveResolver', 'isArchived', 'close', 'handle',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-13C6425482',
    title: 'Publish wrapper forwards request metrics through the shipped adapter',
    async run(ctx) {
      const deviceDir = join(ctx.universeRoot, 'cause-elsewhere-13c6425482');
      const appsRoot = join(deviceDir, 'apps');
      const deviceLog = join(deviceDir, 'real-app-host.jsonl');
      mkdirSync(appsRoot, { recursive: true });
      const calls: string[] = [];
      const loaded = loadNexusAppHost(appsRoot);
      const realHost = loaded.appHost as HostWithRequestMetrics;
      Object.defineProperty(realHost, 'requestMetrics', {
        configurable: true,
        value: (appSlug: string) => {
          calls.push(`requestMetrics:${appSlug}`);
          appendFileSync(deviceLog, `${JSON.stringify({ capability: 'requestMetrics', appSlug })}\n`);
          return { requests: 7, errors: 1 };
        },
      });
      const adapter = createAppPublishServerAdapter(realHost, {
        getManifest: slug => realHost.getManifest(slug),
        authorizeOwner: () => false,
        rootForApp: slug => join(deviceDir, 'published', slug),
        originForApp: slug => `https://${slug}--test.elanous.app`,
        now: () => Date.parse('2026-11-07T00:00:00.000Z'),
      });
      const shippedHost = adapter.appHost as HostWithRequestMetrics;

      try {
        const routeProbe = await adapter.handleApiRequest(new Request(
          'http://nexus.invalid/v1/apps/voice-notes/publish',
          { method: 'GET' },
        ));
        if (routeProbe?.status !== 405) {
          return fail('U1 shipped publish entry was not exercised', `status=${routeProbe?.status ?? 'missing'}`);
        }

        const metrics = shippedHost.requestMetrics?.('voice-notes');
        if (JSON.stringify(metrics) !== JSON.stringify({ requests: 7, errors: 1 })) {
          return fail('C1 requestMetrics was not forwarded', `expected literal metrics, got ${JSON.stringify(metrics)}`);
        }
        if (calls[0] !== 'requestMetrics:voice-notes') {
          return fail('U1 shipped adapter did not reach the real app host', `calls=${JSON.stringify(calls)}`);
        }

        const realSurface = existingHostCapabilities.map(capability => typeof realHost[capability]);
        const wrappedSurface = existingHostCapabilities.map(capability => typeof shippedHost[capability]);
        if (JSON.stringify(wrappedSurface) !== JSON.stringify(realSurface)) {
          return fail('E1 existing app-host capabilities changed', `real=${JSON.stringify(realSurface)} wrapped=${JSON.stringify(wrappedSurface)}`);
        }
        if (JSON.stringify(shippedHost.slugs) !== JSON.stringify(realHost.slugs)) {
          return fail('E1 existing app-host slugs changed', `real=${JSON.stringify(realHost.slugs)} wrapped=${JSON.stringify(shippedHost.slugs)}`);
        }

        ctx.recorder.event('sup:cause-elsewhere-request-metrics', {
          engine: ctx.engine,
          metricsRequests: 7,
          metricsErrors: 1,
          adapterRouteStatus: 405,
          existingCapabilities: existingHostCapabilities.length,
          realHost: true,
        });
        return { ok: true };
      } finally {
        realHost.close();
      }
    },
  },
];
