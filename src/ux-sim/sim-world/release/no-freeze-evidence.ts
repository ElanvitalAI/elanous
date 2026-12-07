/** Recorded release artifacts and a separate main landing receipt. */
export interface HistoricalNoFreezeEvidence {
  cut: { version: string; at: string; sha: string; source: string };
  publication: { version: string; at: string; sha: string; source: string };
  landing: { base: string; mergedAt: string; sha: string; source: string };
}

const windowStart = Date.parse('2026-12-04T19:00:00Z');
const windowEnd = Date.parse('2026-12-04T21:00:00Z');
const fullSha = /^[0-9a-f]{40}$/;

export function historicalEvidenceFailure(evidence: HistoricalNoFreezeEvidence | null): string | null {
  if (!evidence) return 'Missing historical cut, publication or landing evidence';
  const { cut, publication, landing } = evidence;
  const sources = [cut.source, publication.source, landing.source].map(source => source.trim());
  if (sources.some(source => !source) || new Set(sources).size !== sources.length) {
    return 'Cut, publication and landing require separate recorded sources';
  }
  if (cut.version !== '0.4.5' || publication.version !== cut.version || landing.base !== 'main') {
    return 'Expected release 0.4.5 and a landing on main';
  }
  const cutAt = Date.parse(cut.at);
  const publishedAt = Date.parse(publication.at);
  const mergedAt = Date.parse(landing.mergedAt);
  if (!(windowStart <= cutAt && cutAt < mergedAt && mergedAt < publishedAt && mergedAt < windowEnd)) {
    return 'Expected a main landing after the cut and before publication inside the 19:00Z–21:00Z window';
  }
  if (![cut.sha, publication.sha, landing.sha].every(sha => fullSha.test(sha)) ||
      cut.sha !== publication.sha || landing.sha === cut.sha) {
    return `Release must stay at the recorded cut SHA (cut ${cut.sha}, publication ${publication.sha}) while main lands`;
  }
  return null;
}
