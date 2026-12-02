import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'bun:test';
import {
  ARCH_DOC_PRO_MIN_SCORE,
  evaluateArchDocProSuite,
  evaluateArchitectureQualityRubric,
  type ArchDocProSuiteEntry,
} from './architecture-rubric.js';

const ticketingStructuredDesignPath = fileURLToPath(
  new URL('../../../plugins/architecture-deliverables/examples/structured-ticketing-local.json', import.meta.url),
);
const ticketingStructuredDesign = JSON.parse(readFileSync(ticketingStructuredDesignPath, 'utf-8'));
const fakePdfDigest = createHash('sha256').update('rendered-arch-doc-pro-pdf-bytes').digest('hex');

function buildPdfExtractedText(sections: Record<string, string>): string {
  return Object.entries(sections)
    .map(([heading, body]) => `${heading}\n${body} Verified body text for rendered PDF check.`)
    .join('\n\n');
}

function makeProDocument(spec: {
  domainId: string;
  title: string;
  actor: string;
  entityA: string;
  entityB: string;
  endpoint: string;
  conflictDetail: string;
  structuredDesign?: unknown;
}): ArchDocProSuiteEntry {
  const sections: Record<string, string> = {
    context: [
      `Browser frontend (FE) connects over HTTPS through the public relay reverse proxy to the Bun backend (BE) API server and local SQLite database (DB) for ${spec.title}.`,
      '```mermaid',
      'flowchart LR',
      `  FE["${spec.actor} Browser FE"] --> Relay["Public Relay Proxy"]`,
      '  Relay --> BE["Bun Backend API"]',
      '  BE --> DB["SQLite Database"]',
      '```',
    ].join('\n'),
    dataModel: [
      `Persistent SQLite schema with PRIMARY KEY (PK), FOREIGN KEY (FK), UNIQUE lock constraint, and WAL transaction journal for ${spec.entityA} and ${spec.entityB}.`,
      '```mermaid',
      'erDiagram',
      `  ${spec.entityA} {`,
      '    string id PK',
      '    string status',
      '  }',
      `  ${spec.entityB} {`,
      '    string id PK',
      '    string parent_id FK',
      '    string idempotency_key',
      '  }',
      `  ${spec.entityA} ||--o{ ${spec.entityB} : "owns"`,
      '```',
    ].join('\n'),
    api: [
      `POST ${spec.endpoint} — request JSON body with Idempotency-Key header and item identifier; response returns 201 JSON payload on creation, 400 on invalid input, and 409 Conflict when already claimed.`,
      `GET ${spec.endpoint} — returns 200 JSON list response with pagination params and 404 when resource is absent.`,
    ].join('\n'),
    sequences: [
      `Core request and concurrency conflict path: ${spec.conflictDetail}`,
      '```mermaid',
      'sequenceDiagram',
      '  participant FE',
      '  participant Relay',
      '  participant BE',
      '  participant DB',
      `  FE->>Relay: POST ${spec.endpoint}`,
      '  Relay->>BE: Forward signed request',
      '  BE->>DB: BEGIN IMMEDIATE transaction lock',
      '  alt available',
      '    DB-->>BE: COMMIT row created',
      '    BE-->>FE: 201 Created',
      '  else conflict',
      '    DB-->>BE: UNIQUE constraint rollback',
      '    BE-->>FE: 409 Conflict',
      '  end',
      '```',
    ].join('\n'),
    deployment: [
      'Local deployment: single-host Bun process via `bun run start` on localhost port 3000 with local SQLite file and operator relay.',
      'GCP expansion proposal (unbuilt): Cloud Run stateless backend, Cloud SQL PostgreSQL with private VPC, and Cloud Armor edge protection when concurrency exceeds local host limits.',
    ].join('\n'),
    security: [
      'Session authentication and owner authorization (RBAC) enforced on mutations; strict schema input validation and parameterized SQL queries prevent injection; secrets stay in env vars with TLS termination and rate-limit audit logs.',
    ].join('\n'),
    tradeOffs: [
      'Scalability assumption: local SQLite serves moderate single-host concurrency with low latency; alternative PostgreSQL + Redis cache was compared; decision trade-off chooses SQLite WAL first to minimize operational complexity and migrate on measured write contention.',
    ].join('\n'),
    operations: [
      'Structured JSON logging with request-id to stdout; GET /health readiness and liveness probe checking DB connectivity; documented restart, SQLite backup/restore, and deployment undo rollback steps.',
    ].join('\n'),
  };

  const markdown = [
    `# ${spec.title}`,
    ...Object.entries(sections).map(([key, body]) => `## ${key}\n${body}`),
    '## references',
    '- [Backend API](backend/api.ts)',
    '- [Database schema](database/schema.ts)',
  ].join('\n\n');

  return {
    domainId: spec.domainId,
    title: spec.title,
    markdown,
    sections,
    files: ['backend/api.ts', 'database/schema.ts'],
    structuredDesign: spec.structuredDesign,
    pdfInspection: {
      pdfSha256: fakePdfDigest,
      pageCount: 4,
      extractedText: buildPdfExtractedText(sections),
    },
    visualReview: {
      reviewed: true,
      reviewer: 'jud-visual-reviewer',
      pdfChecked: true,
      diagramsChecked: true,
      defects: [],
    },
  };
}

describe('ARCH-DOC-PRO practical-quality rubric (human + 2 blind domains + rendered PDF/diagram review)', () => {
  test('primary domain (reusing MVP-B structured diagram writer) + 2 blind domains all pass >=85/100, >=50% per criterion, 0 missing required, and rendered inspection', async () => {
    const primary = makeProDocument({
      domainId: 'concert-ticketing',
      title: 'Concert Ticketing Architecture',
      actor: 'Fan',
      entityA: 'SEAT',
      entityB: 'BOOKING',
      endpoint: '/api/bookings',
      conflictDetail: 'Concurrent seat reservation triggers SQLite UNIQUE constraint rollback and returns 409 Conflict.',
      structuredDesign: ticketingStructuredDesign,
    });
    const blindRestaurant = makeProDocument({
      domainId: 'restaurant-reservation',
      title: 'Restaurant Table Reservation Architecture',
      actor: 'Diner',
      entityA: 'DINING_TABLE',
      entityB: 'RESERVATION',
      endpoint: '/api/reservations',
      conflictDetail: 'Double booking the same table time slot rolls back the transaction and returns 409 Conflict.',
    });
    const blindLibrary = makeProDocument({
      domainId: 'library-lending',
      title: 'Library Book Lending Architecture',
      actor: 'Member',
      entityA: 'BOOK_COPY',
      entityB: 'LOAN',
      endpoint: '/api/loans',
      conflictDetail: 'Simultaneous checkout on the last available copy fails closed with 409 Conflict and rollback.',
    });

    const suite = await evaluateArchDocProSuite({
      primary,
      blind: [blindRestaurant, blindLibrary],
    });

    expect(suite.ok).toBe(true);
    expect(suite.failureReasons).toEqual([]);
    // 출처: 내부 문서 `DEMO-1116-TIMELY`
    expect(suite.primary.result.totalScore).toBeGreaterThanOrEqual(ARCH_DOC_PRO_MIN_SCORE);
    expect(suite.primary.result.belowHalfCriteria).toEqual([]);
    expect(suite.primary.result.missingRequired).toEqual([]);
    expect(suite.primary.result.renderedCheck.ok).toBe(true);
    expect(suite.primary.result.renderedCheck.editableDiagram).toBeDefined();
    // 출처: 내부 문서 `DEMO-1116-TIMELY`
    expect(suite.primary.result.renderedCheck.editableDiagram!.nodeCount).toBeGreaterThan(0);
    expect(suite.primary.result.renderedCheck.editableDiagram!.drawioSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(suite.primary.result.renderedCheck.editableDiagram!.svgSha256).toMatch(/^[a-f0-9]{64}$/u);

    expect(suite.blind).toHaveLength(2);
    for (const entry of suite.blind) {
      expect(entry.result.ok).toBe(true);
      // 출처: 내부 문서 `DEMO-1116-TIMELY`
      expect(entry.result.totalScore).toBeGreaterThanOrEqual(ARCH_DOC_PRO_MIN_SCORE);
      expect(entry.result.belowHalfCriteria).toEqual([]);
      expect(entry.result.missingRequired).toEqual([]);
      expect(entry.result.renderedCheck.ok).toBe(true);
      expect(entry.result.renderedCheck.mermaidParseIssues).toEqual([]);
      expect(entry.result.renderedCheck.pdfMissingSections).toEqual([]);
    }
  });

  test('fails closed when required practical-quality elements are missing (relay, conflict path, GCP expansion, or /health)', async () => {
    const base = makeProDocument({
      domainId: 'clinic-booking',
      title: 'Clinic Appointment Architecture',
      actor: 'Patient',
      entityA: 'SLOT',
      entityB: 'APPOINTMENT',
      endpoint: '/api/appointments',
      conflictDetail: 'Double-booked slot triggers rollback and 409 Conflict.',
    });

    const noRelay = {
      ...base,
      markdown: base.markdown.replaceAll('relay', 'pipe').replaceAll('Relay', 'Pipe').replaceAll('reverse proxy', 'direct'),
      sections: { ...base.sections, context: base.sections.context!.replaceAll('relay', 'pipe').replaceAll('Relay', 'Pipe').replaceAll('reverse proxy', 'direct') },
    };
    const rRelay = await evaluateArchitectureQualityRubric(noRelay);
    expect(rRelay.ok).toBe(false);
    expect(rRelay.missingRequired).toContain('context:relay');

    const noGcp = {
      ...base,
      markdown: base.markdown.replace(/GCP expansion proposal[^\n]*/u, 'No cloud plan described.'),
      sections: { ...base.sections, deployment: 'Local deployment via bun run start on port 3000.' },
    };
    const rGcp = await evaluateArchitectureQualityRubric(noGcp);
    expect(rGcp.ok).toBe(false);
    expect(rGcp.missingRequired).toContain('deployment:gcp-expansion');

    const noHealth = {
      ...base,
      markdown: base.markdown.replace(/GET \/health[^\n]*/u, 'Structured JSON logging to stdout with restart and backup steps.'),
      sections: { ...base.sections, operations: 'Structured JSON logging to stdout with restart and backup steps.' },
    };
    const rHealth = await evaluateArchitectureQualityRubric(noHealth);
    expect(rHealth.ok).toBe(false);
    expect(rHealth.missingRequired).toContain('operations:health');
  });

  test('fails closed when totalScore >= 85 but any single criterion falls below 50% (항목절반이상)', async () => {
    const base = makeProDocument({
      domainId: 'warehouse-dispatch',
      title: 'Warehouse Dispatch Architecture',
      actor: 'Operator',
      entityA: 'PALLET',
      entityB: 'DISPATCH',
      endpoint: '/api/dispatches',
      conflictDetail: 'Concurrent pallet lock conflict rolls back and returns 409 Conflict.',
    });
    const weakOpsText = 'Standard console output with stdout log lines only.';
    const weakOps = {
      ...base,
      markdown: base.markdown.replace(base.sections.operations!, weakOpsText),
      sections: { ...base.sections, operations: weakOpsText },
    };
    const result = await evaluateArchitectureQualityRubric(weakOps);
    expect(result.ok).toBe(false);
    // 출처: 내부 문서 `DEMO-1116-TIMELY`
    expect(result.totalScore).toBeGreaterThanOrEqual(ARCH_DOC_PRO_MIN_SCORE);
    expect(result.belowHalfCriteria).toEqual(['operations']);
    expect(result.failureReasons.some((reason) => reason.startsWith('CRITERIA_BELOW_HALF:operations'))).toBe(true);
  });

  test('fails closed when rendered PDF inspection or visual diagram review is missing, unreviewed, or has defects', async () => {
    const base = makeProDocument({
      domainId: 'fleet-scheduler',
      title: 'Fleet Scheduler Architecture',
      actor: 'Dispatcher',
      entityA: 'VEHICLE',
      entityB: 'ASSIGNMENT',
      endpoint: '/api/assignments',
      conflictDetail: 'Overlapping assignment triggers 409 Conflict rollback.',
    });

    const noVisual = await evaluateArchitectureQualityRubric({ ...base, visualReview: null });
    expect(noVisual.ok).toBe(false);
    expect(noVisual.renderedCheck.issues).toContain('VISUAL_REVIEW_MISSING');

    const defectiveVisual = await evaluateArchitectureQualityRubric({
      ...base,
      visualReview: { reviewed: true, reviewer: 'jud', pdfChecked: true, diagramsChecked: true, defects: ['truncated ERD box'] },
    });
    expect(defectiveVisual.ok).toBe(false);
    expect(defectiveVisual.renderedCheck.issues).toContain('VISUAL_REVIEW_DEFECTS:1');

    const missingPdfBody = await evaluateArchitectureQualityRubric({
      ...base,
      pdfInspection: { pdfSha256: fakePdfDigest, pageCount: 1, extractedText: 'context\nshort\n' },
    });
    expect(missingPdfBody.ok).toBe(false);
    expect(missingPdfBody.renderedCheck.pdfMissingSections.length).toBeGreaterThan(0); // 출처: 내부 문서 `DEMO-1116-TIMELY`
  });

  test('failure injections: rejects <2 blind domains, duplicate domains, broken MVP-B diagram JSON, and unreadable empty markdown', async () => {
    const primary = makeProDocument({
      domainId: 'event-checkin',
      title: 'Event Check-In Architecture',
      actor: 'Staff',
      entityA: 'PASS',
      entityB: 'CHECKIN',
      endpoint: '/api/checkins',
      conflictDetail: 'Duplicate scan triggers 409 Conflict rollback.',
    });
    const blindOne = makeProDocument({
      domainId: 'study-room',
      title: 'Study Room Booking Architecture',
      actor: 'Student',
      entityA: 'ROOM',
      entityB: 'HOLD',
      endpoint: '/api/holds',
      conflictDetail: 'Concurrent room hold triggers 409 Conflict rollback.',
    });

    const tooFewBlind = await evaluateArchDocProSuite({ primary, blind: [blindOne] });
    expect(tooFewBlind.ok).toBe(false);
    expect(tooFewBlind.failureReasons.some((r) => r.startsWith('INSUFFICIENT_BLIND_DOMAINS'))).toBe(true);

    const dupBlind = await evaluateArchDocProSuite({ primary, blind: [blindOne, blindOne] });
    expect(dupBlind.ok).toBe(false);
    expect(dupBlind.failureReasons).toContain('DUPLICATE_DOMAIN_ID:study-room');

    const brokenDiagram = await evaluateArchitectureQualityRubric({
      ...primary,
      structuredDesign: { schemaVersion: 1, nodes: 'invalid' },
    });
    expect(brokenDiagram.ok).toBe(false);
    expect(brokenDiagram.renderedCheck.issues).toContain('STRUCTURED_DIAGRAM_EXPORT_FAILED');

    const emptyDoc = await evaluateArchitectureQualityRubric({
      markdown: '',
      sections: {},
      pdfInspection: null,
      visualReview: null,
    });
    expect(emptyDoc.ok).toBe(false);
    expect(emptyDoc.renderedCheck.issues).toContain('ARCHITECTURE_MARKDOWN_EMPTY');
    expect(emptyDoc.renderedCheck.issues).toContain('PDF_INSPECTION_MISSING');
  });
});
