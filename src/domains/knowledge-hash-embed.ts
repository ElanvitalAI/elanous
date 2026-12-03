// Deterministic local embedding — feature hashing over word unigrams + character trigrams (Hangul-friendly),
// L2-normalized. No model, no API, no subscription: it always works, offline and reproducibly. Born in the
// search bench (SEARCH-BENCH Track I) and promoted here so product paths (project knowledge · DESKTOP-PROJECT-KNOWLEDGE)
// and the bench share one implementation.
export const HASH_DIM = 256;

function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/** Deterministic feature-hashing embedding: word unigrams + character trigrams (Hangul-friendly), L2-normalized. */
export function hashEmbed(text: string): Float32Array {
  const v = new Float32Array(HASH_DIM);
  const words = text.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter((w) => w.length > 1).slice(0, 4000);
  const add = (feature: string, weight: number) => {
    const h = fnv1a(feature);
    v[h % HASH_DIM]! += (h & 0x80000000 ? -1 : 1) * weight;
  };
  for (const w of words) {
    add(`w:${w}`, 1);
    if (w.length >= 3) for (let i = 0; i + 3 <= w.length; i += 1) add(`t:${w.slice(i, i + 3)}`, 0.5);
  }
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < v.length; i += 1) v[i] = v[i]! / norm;
  return v;
}
