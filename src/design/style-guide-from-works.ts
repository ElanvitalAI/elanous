import { loadSharp } from '../image/load-sharp.js';
import { paletteFromImage } from './palette-extract.js';

const sections = ['Colour', 'Format and layout', 'Typography', 'Imagery', 'Do and avoid'] as const;

/** Draft only: callers must not use this as an approved style guide. */
export async function styleGuideFromWorks(works: readonly { name: string; imageBase64: string }[], ask: (system: string, user: string) => Promise<string>) {
  const sources: { name: string; width: number; height: number; colours: string[] }[] = [];
  const unreadable: string[] = [];
  const sharp = works.length ? await loadSharp() : undefined;
  for (const work of works) {
    try {
      const bytes = Buffer.from(work.imageBase64, 'base64');
      const metadata = await sharp!(bytes, { limitInputPixels: 40000000 }).metadata();
      const palette = await paletteFromImage(bytes);
      if (!metadata.width || !metadata.height || !palette.length) throw new Error('No visible image');
      sources.push({ name: work.name, width: metadata.width, height: metadata.height, colours: palette.map(row => row.hex) });
    } catch { unreadable.push(work.name); }
  }
  if (!sources.length) throw new Error('No readable works.');
  const answer = await ask('Draft a style guide from the provided image measurements only. Return a JSON object with exactly these nonempty string keys: "Colour", "Format and layout", "Typography", "Imagery", "Do and avoid". Separate observations from recommendations; explicitly say when evidence is insufficient. Dimensions and colours do not establish font, composition, subject, logo or identity. Do not claim to have seen the images. Reference works for atmosphere, not imitation; do not copy logos or people.', JSON.stringify(sources));
  let parsed: unknown;
  try { parsed = JSON.parse(answer); } catch { throw new Error('Invalid style guide.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid style guide.');
  const row = parsed as Record<string, unknown>;
  if (sections.some(section => typeof row[section] !== 'string' || !(row[section] as string).trim() || /^(unknown|done|passed)$/i.test((row[section] as string).trim()))) throw new Error('Incomplete style guide.');
  // Pixel colours and dimensions cannot support claims about fonts or subjects. A model's
  // assertion is not a measurement, even if it ignored the prompt's uncertainty rule.
  const guide = sections.map(section => `## ${section}\n${section === 'Typography' || section === 'Imagery' ? 'Not measured.' : (row[section] as string).trim()}`).join('\n\n');
  return { status: 'draft' as const, guide: unreadable.length ? `${guide}\n\nUnreadable works (not used as sources): ${unreadable.join(', ')}` : guide, sources: sources.map(source => source.name), unreadable };
}
