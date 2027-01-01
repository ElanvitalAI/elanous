// CLOUD-LEAVE-LIST-IN-THE-DESIGN — Every cloud design says how to come back
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateStructuredDesign } from '../../../graph-runner/architecture-output/structured-design.js';
import { buildTieredDesigns } from '../../gcp-architect-expand/tiered-design.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ICON = {
  run: 'Unique Icons/Cloud Run/PNG/CloudRun-512-color-rgb.png',
  sql: 'Unique Icons/Cloud SQL/PNG/CloudSQL-512-color.png',
  storage: 'Unique Icons/Cloud Storage/PNG/Cloud_Storage-512-color.png',
  spanner: 'Unique Icons/Cloud Spanner/PNG/CloudSpanner-512-color.png',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CLOUD-LEAVE-LIST-IN-THE-DESIGN',
    title: 'Every cloud design says how to come back',
    async run(ctx) {
      const workDir = join(ctx.universeRoot, `cloud-leave-${ctx.seed}`);
      mkdirSync(workDir, { recursive: true });

      const designPath = join(workDir, 'cloud-design.json');
      const cloudInput = {
        schemaVersion: 1,
        title: 'Synthetic Cloud Design',
        version: '1.0',
        summary: 'Cloud design with database and files',
        background: 'Synthetic cloud design in test universe',
        deployment: { provider: 'gcp', project: 'sim-proj', region: 'asia-northeast3', vpc: 'sim-vpc' },
        nodes: [
          { id: 'users', label: 'Users', service: 'Browser clients', layer: 'users', zone: 'external' },
          { id: 'app', label: 'App', service: 'Cloud Run', layer: 'application', zone: 'project', icon: ICON.run },
          { id: 'db', label: 'Database', service: 'Cloud SQL', layer: 'data', zone: 'project', icon: ICON.sql },
          { id: 'files', label: 'Files', service: 'Cloud Storage', layer: 'data', zone: 'project', icon: ICON.storage },
        ],
        flows: [
          { from: 'users', to: 'app', label: 'request', kind: 'sync' },
          { from: 'app', to: 'db', label: 'read/write', kind: 'sync' },
          { from: 'app', to: 'files', label: 'store files', kind: 'sync' },
        ],
        requirements: [{ id: 'R1', kind: 'functional', statement: 'Store data and files', verification: 'test' }],
        security: [{ class: 'internal', data: 'records', controls: 'iam' }],
        capacity: [{ item: 'requests', assumption: '100/day', verification: 'load' }],
        costs: [{ item: 'compute', formula: 'flat', monthlyUsd: 0 }],
        savings: [{ name: 'local', mechanism: 'single host', guardrail: 'backup' }],
        alternatives: [{ name: 'local', when: 'small', tradeoff: 'manual' }],
        decisions: [{ id: 'D1', decision: 'cloud', rationale: 'test', revisit: 'cost' }],
        references: [{ title: 'leave-again', url: 'https://cloud.google.com/exit-cloud' }],
      };
      writeFileSync(designPath, JSON.stringify(cloudInput, null, 2));

      // U1 + C1: design with a database and files on a cloud
      const parsedCloud = JSON.parse(readFileSync(designPath, 'utf8'));
      const cloudOut = generateStructuredDesign(parsedCloud);
      const dbExit = cloudOut.exitSummary.find(entry => entry.service === 'Cloud SQL');
      const filesExit = cloudOut.exitSummary.find(entry => entry.service === 'Cloud Storage');
      if (!dbExit || dbExit.difficulty !== 'easy' || dbExit.leaveWhen !== 'a daily copy on one computer is enough' || !dbExit.exportHow.includes('pg_dump')) {
        return simWorldFailure(`C1 expected Cloud SQL exit summary from pack; observed ${JSON.stringify(dbExit)}`);
      }
      if (!filesExit || filesExit.difficulty !== 'easy' || filesExit.leaveWhen !== 'files and their copy fit on one disk' || !filesExit.exportHow.includes('Download files to a local folder')) {
        return simWorldFailure(`C1 expected Cloud Storage exit summary from pack; observed ${JSON.stringify(filesExit)}`);
      }

      const listAt = cloudOut.html.indexOf('data-el="design.cloud.leave-list"');
      if (listAt < 0 || !cloudOut.html.slice(listAt).includes('Cloud SQL') || !cloudOut.html.slice(listAt).includes('Cloud Storage')) {
        return simWorldFailure('C1 expected database and files in the rendered design exit list');
      }

      // C1 (hard part named before choice): tiered plans with Spanner disclose Spanner before choice
      const tiered = buildTieredDesigns({
        title: 'Notification Service',
        summary: 'Synthetic requirement for tiered cloud choice',
        requirements: ['Deliver notifications reliably'],
        region: 'asia-northeast3',
        dataClass: 'internal',
        traffic: {
          monthlyRequests: 100000,
          cpuSecondsPerRequest: 0.01,
          memoryGibSecondsPerRequest: 0.02,
          peakConcurrent: 20,
          targetLatencySeconds: 0.5,
          monthlyNotifications: 5000,
          storageGib: 10,
          egressGib: 5,
          logGib: 1,
        },
      });
      if (tiered.realGcpCalls !== 0) {
        return simWorldFailure(`C1 expected no real cloud calls; observed ${tiered.realGcpCalls}`);
      }
      const largePlan = tiered.plans.find(p => p.tier === 'large');
      if (!largePlan || !largePlan.hardParts.includes('Spanner') || !largePlan.hardPartWarning?.includes('Spanner')) {
        return simWorldFailure(`C1 expected hard part Spanner disclosed before choice; observed ${JSON.stringify(largePlan?.hardPartWarning)}`);
      }

      const hardHtml = generateStructuredDesign(largePlan.design).html;
      const warningAt = hardHtml.indexOf('data-el="design.cloud.hard-leave-warning"');
      if (warningAt < 0 || warningAt > hardHtml.indexOf('<h2>대안</h2>') || !hardHtml.slice(warningAt, hardHtml.indexOf('<h2>대안</h2>')).includes('Spanner')) {
        return simWorldFailure('C1 expected rendered Spanner warning before alternatives');
      }

      // E1: design without a cloud part has no exit list or warning
      const localOut = generateStructuredDesign({
        ...cloudInput,
        deployment: { provider: 'local', project: 'local', region: 'local', vpc: 'local-vpc' },
        nodes: [
          { id: 'users', label: 'Users', service: 'Browser clients', layer: 'users', zone: 'external' },
          { id: 'app', label: 'App', service: 'One process', layer: 'application', zone: 'vpc' },
          { id: 'db', label: 'Database', service: 'SQLite file', layer: 'data', zone: 'vpc' },
          { id: 'files', label: 'Files', service: 'Local folder', layer: 'data', zone: 'vpc' },
        ],
      });
      if (localOut.html.includes('data-el="design.cloud.leave-list"') || localOut.exitSummary.length !== 0 || localOut.hardParts.length !== 0 || localOut.hardPartWarning !== null) {
        return simWorldFailure(`E1 expected empty exit summary for local design; observed ${JSON.stringify(localOut.exitSummary)}`);
      }

      ctx.recorder.event('cloud.leave-list', {
        cloudParts: cloudOut.exitSummary.length,
        hardParts: largePlan.hardParts,
        localParts: localOut.exitSummary.length,
      });
      return { ok: true };
    },
  },
];
