// SECRET-TEXT-URL-USERINFO (0.4.16 P1 · #89996):
// Verifies that `SECRET_TEXT_RULES` / `redactSecretText` / `redactSecrets` redact RFC 3986 URL userinfo
// credentials (`https://user:pass@host`, `https://tok@host`, DB/Redis/Git/WS URLs) across logs,
// review observations, and compaction summaries without altering normal URLs, @handles, query emails, or plain emails.

import { describe, expect, test } from 'bun:test';
import { redactSecrets, redactSecretText } from './secret-redaction.js';

describe('SECRET-TEXT-URL-USERINFO (0.4.16 P1): URL userinfo credential redaction', () => {
  test('redacts user:pass@ and token@ URL userinfo across HTTP, Git, DB, Redis, and WebSocket schemes', () => {
    const cases: ReadonlyArray<[string, string]> = [
      [
        'curl https://alice:s3cr3tPass@api.example.com/v1/items',
        'curl https://***@api.example.com/v1/items',
      ],
      [
        'remote: https://tok_live_987654321@github.com/org/repo.git',
        'remote: https://***@github.com/org/repo.git',
      ],
      [
        'git+https://x-access-token:ghp_1234567890abcdefghij1234@github.com/org/private.git',
        'git+https://***@github.com/org/private.git',
      ],
      [
        'DATABASE_URL=postgres://admin:Hunter2!@db.internal:5432/prod',
        'DATABASE_URL=postgres://***@db.internal:5432/prod',
      ],
      [
        'redis://:onlypassword@cache.internal:6379/0',
        'redis://***@cache.internal:6379/0',
      ],
      [
        'wss://stream_tok_abc@realtime.example.com/feed',
        'wss://***@realtime.example.com/feed',
      ],
      [
        'http://svc:pw@[::1]:8080/health',
        'http://***@[::1]:8080/health',
      ],
    ];

    for (const [input, expected] of cases) {
      const redacted = redactSecretText(input);
      expect(redacted).toBe(expected);
      // Idempotent on second pass
      expect(redactSecretText(redacted)).toBe(expected);
    }
  });

  test('preserves normal URLs, @handle paths, npm scoped packages, query emails, fragments, and plain emails', () => {
    const safeInputs = [
      'https://example.com/v1/status',
      'https://github.com/joosung80/elanous-agent/pull/41600',
      'https://example.com/@alice/posts/42',
      'https://registry.npmjs.org/@elanous/sim',
      'https://example.com/users?email=alice@example.com&role=member',
      'https://example.com/docs#contact@team',
      'mailto:alice@example.com',
      'Contact alice@example.com or git@github.com:org/repo.git for details.',
    ];

    for (const safe of safeInputs) {
      expect(redactSecretText(safe)).toBe(safe);
    }
  });

  test('protects structured log, review-observation, and compaction-summary payloads via redactSecrets', () => {
    const payload = {
      logLine: 'fetch failed for https://ops:TopSecret99@mirror.internal/index.json',
      reviewObservation: {
        summary: 'PR diff leaked https://pat_999999999@git.example.com/app.git in build output',
        safeRef: 'https://github.com/org/repo/blob/main/README.md',
      },
      compactionSummary: [
        'Connected to postgres://writer:pw1234@pg.local:5432/app and synced https://example.com/@team/notes',
      ],
    };

    const cleaned = redactSecrets(payload);
    expect(cleaned.logLine).toBe('fetch failed for https://***@mirror.internal/index.json');
    expect(cleaned.reviewObservation.summary).toBe('PR diff leaked https://***@git.example.com/app.git in build output');
    expect(cleaned.reviewObservation.safeRef).toBe('https://github.com/org/repo/blob/main/README.md');
    expect(cleaned.compactionSummary[0]).toBe('Connected to postgres://***@pg.local:5432/app and synced https://example.com/@team/notes');
    expect(JSON.stringify(cleaned)).not.toContain('TopSecret99');
    expect(JSON.stringify(cleaned)).not.toContain('pat_999999999');
    expect(JSON.stringify(cleaned)).not.toContain('pw1234');
  });
});
