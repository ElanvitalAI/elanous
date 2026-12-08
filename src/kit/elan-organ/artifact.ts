// kit/elan-organ/artifact — the artifact envelope contract elanous/elan-artifact@1 (ELAN-DEPT-TEMPLATES · graphs/loop-agents/_shared/elan-artifact.yaml).
// S: a department Elan produces a file (requirements · budget sheet · booth image · teaser) whose numbers its peers must agree with.
// C: a summary line loses provenance, and a malformed file silently disappears from the captain's package.
// Q: one envelope every department body writes into $ELANOUS_ELAN_ARTIFACTS, that the organ reads without trusting arbitrary JSON?
// A: `parseArtifactEnvelope` validates it · `readArtifactEnvelopes(dir)` lists every refusal (never drops one) · `artifactFact` reads
//    `<dept>.<name>.<fact>` for aggregate@1 checks.
// 세 얼굴: 관측 = envelopes ⊕ refused files / 판단 근거 = the contract / 수복과 인계 = a refused file is named with its errors.
import { readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export interface ArtifactEnvelope {
  readonly apiVersion: 'elanous/elan-artifact@1';
  readonly id: string;
  readonly kind: 'doc' | 'sheet' | 'image' | '3d' | 'video' | 'page' | 'audio' | 'package';
  readonly title: string;
  readonly path: string;
  readonly producedBy: { readonly elan: string; readonly template: string; readonly role: string };
  readonly version: number;
  readonly facts: Readonly<Record<string, number | string | boolean>>;
}
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const textValue = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

export const artifactIdPattern = /^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+$/u;

export function parseArtifactEnvelope(text: string): { envelope: ArtifactEnvelope } | { errors: string[] } {
  let v: unknown;
  try { v = JSON.parse(text); } catch (e) { return { errors: [`json: ${(e as Error).message}`] }; }
  if (!object(v)) return { errors: ['envelope: expected object'] };
  const errors: string[] = [];
  if (v.apiVersion !== 'elanous/elan-artifact@1') errors.push('apiVersion: expected elanous/elan-artifact@1');
  if (typeof v.id !== 'string' || !artifactIdPattern.test(v.id)) errors.push('id: expected dot-separated artifact identifier');
  if (typeof v.kind !== 'string' || !['doc', 'sheet', 'image', '3d', 'video', 'page', 'audio', 'package'].includes(v.kind)) errors.push('kind: invalid');
  for (const k of ['title', 'path']) if (!textValue(v[k])) errors.push(`${k}: required text`);
  if (!object(v.producedBy)) errors.push('producedBy: expected object');
  else for (const k of ['elan', 'template', 'role']) if (!textValue(v.producedBy[k])) errors.push(`producedBy.${k}: required text`);
  if (!Number.isSafeInteger(v.version) || (v.version as number) < 1) errors.push('version: expected positive integer');
  if (!object(v.facts)) errors.push('facts: expected object');
  else for (const [key, value] of Object.entries(v.facts)) {
    if (!key || !(['string', 'boolean'].includes(typeof value) || (typeof value === 'number' && Number.isFinite(value)))) errors.push(`facts.${key}: expected number, string or boolean`);
  }
  return errors.length ? { errors } : { envelope: v as unknown as ArtifactEnvelope };
}

export function readArtifactEnvelopes(dir: string): { envelopes: ArtifactEnvelope[]; refused: { file: string; errors: string[] }[] } {
  const envelopes: ArtifactEnvelope[] = [];
  const refused: { file: string; errors: string[] }[] = [];
  let names: string[];
  try { names = readdirSync(dir).filter(n => n.endsWith('.artifact.json')).sort(); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { envelopes, refused }; throw e; }
  for (const name of names) {
    const file = join(dir, name);
    try {
      const parsed = parseArtifactEnvelope(readFileSync(file, 'utf8'));
      // ELAN-STAGE-LIVE-RUN: a body that names its file relative (12-06 real run: the agy slides body wrote `path: slides-draft.md`)
      // means the file next to the envelope — resolved here so the shelf and the mission folder find it
      if ('errors' in parsed) refused.push({ file, errors: parsed.errors });
      else envelopes.push(isAbsolute(parsed.envelope.path) ? parsed.envelope : { ...parsed.envelope, path: join(dir, parsed.envelope.path) });
    } catch (e) { refused.push({ file, errors: [`read: ${(e as Error).message}`] }); }
  }
  return { envelopes, refused };
}

export function artifactFact(envs: readonly ArtifactEnvelope[], path: string): number | string | boolean | undefined {
  // the artifact id that owns the remaining key answers — `a.b` with fact `c.d` still reads next to an `a.b.c` artifact. Two owners
  // that both have the key (`a.b` fact `c.d` and `a.b.c` fact `d`) are ambiguous: no value, so the check reads «missing» and
  // its owner repairs (Terra #43854)
  const owners = envs.filter(e => path.startsWith(e.id + '.')).flatMap(envelope => {
    const key = path.slice(envelope.id.length + 1);
    return key.split('.').every(Boolean) && Object.hasOwn(envelope.facts, key) ? [envelope.facts[key]] : [];
  });
  return owners.length === 1 ? owners[0] : undefined;
}
