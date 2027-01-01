const REF_RE = /^loop:([a-z][a-z0-9-]*)@([1-9]\d*)$/u;
const ID_RE = /^[a-z][a-z0-9-]{0,62}$/u;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The owner supervisor a trigger graph declares — `{ agent }` or the reason it has none. */
export function detectorOwner(doc: unknown): { agent: string } | { error: string } {
  if (!isObj(doc)) return { error: 'not a mapping' };
  const loop = isObj(doc.loop) ? doc.loop : {};
  if (typeof loop.from_agent === 'string') return ID_RE.test(loop.from_agent) ? { agent: loop.from_agent } : { error: `from_agent ${loop.from_agent} is not an agent id` };
  const sups = Array.isArray(doc.supervisors) ? doc.supervisors.filter(isObj) : [];
  const primary = sups.filter(s => s.role === 'primary');
  if (primary.length !== 1) return { error: `supervisors: names ${primary.length} primary — a detector needs exactly one owner supervisor (supervisors: [{ ref: 'loop:<agent>@1', role: primary }])` };
  const m = REF_RE.exec(str(primary[0]!.ref));
  return m ? { agent: m[1]! } : { error: `supervisors: primary ref ${JSON.stringify(primary[0]!.ref)} is not loop:<agent>@<major>` };
}
