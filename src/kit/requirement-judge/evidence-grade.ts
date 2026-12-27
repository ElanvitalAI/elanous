import { parseProvenanceEvidenceLine } from '../../provenance/provenance.js';
import { formatSimForwardMixVector } from '../../release-loop/sim-forward-mix.js';

export type EvidenceGrade = 'sim' | 'hybrid' | 'real';
export interface EvidenceMixInput {
  readonly cell: string;
  readonly evidence: string;
  /** Boundaries that the independently verified scene actually simulated. */
  readonly boundaries: readonly string[];
  readonly essential?: string;
  readonly scene: string;
  /** Exact run lines whose references were independently validated. */
  readonly verified: ReadonlySet<string>;
}

/** Call only after the scene proof passes. Grade only independently verified real runs.
 * A tag belongs to the preceding run line; an unrelated or absent tag never promotes it. */
export function evidenceGrade(input: EvidenceMixInput): { grade: EvidenceGrade; mix: string } {
  const lines = input.evidence.split(/\r?\n/u);
  const real = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const match = /^실제 증명 (\S+) — \S+ .*?· 칸 (\S+) · rc 0(?:\s|$)/u.exec(lines[i]!);
    if (!match || match[2]!.toUpperCase() !== input.cell.toUpperCase() || !input.verified.has(lines[i]!)) continue;
    const provenance = parseProvenanceEvidenceLine(lines[i + 1] ?? '');
    if (provenance && provenance.source === 'real' && provenance.universe !== 'sim' && provenance.clock !== 'sim') real.add(match[1]!);
  }
  const boundaries = [...new Set(input.boundaries)];
  const entries = boundaries.map(boundary => ({ boundary, mode: real.has(boundary) ? 'real' : `sim(${input.scene})` }));
  const allReal = boundaries.length > 0 && boundaries.every(boundary => real.has(boundary));
  const essentialReal = !!input.essential && boundaries.includes(input.essential) && real.has(input.essential);
  return { grade: allReal ? 'real' : essentialReal ? 'hybrid' : 'sim', mix: formatSimForwardMixVector(entries) };
}

/** Only signatures carrying both the new grade and its mix are graded. Older grade= fields
 * classified proof formats, so they cannot be interpreted as evidence grades. */
export function signatureGrade(evidence: string): EvidenceGrade | 'unknown' {
  let grade: EvidenceGrade | 'unknown' = 'unknown';
  for (const line of evidence.split(/\r?\n/u)) {
    if (!/^🟢 판정 집사 (?:서명|등급 갱신) /u.test(line)) continue;
    const match = / · evidence-grade@1 · grade=(sim|hybrid|real) · mix: /u.exec(line);
    grade = match ? match[1] as EvidenceGrade : 'unknown';
  }
  return grade;
}
