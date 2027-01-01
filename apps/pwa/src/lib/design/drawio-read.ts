// A read-only, deliberately small subset of the mxfile format. No file content is executed.
export interface DrawCell { id: string; parent: string; source: string; target: string; label: string; style: Record<string, string>; vertex: boolean; edge: boolean; x: number; y: number; width: number; height: number; points: { x: number; y: number }[] }
export interface DrawPage { name: string; cells: DrawCell[] }
const num = (s: string | null): number => { const n = Number(s); return Number.isFinite(n) ? n : 0; };
const parse = (xml: string): Document => { const doc = new DOMParser().parseFromString(xml, 'application/xml'); if (doc.querySelector('parsererror, DTD')) throw new Error('Invalid XML'); return doc; };
const text = (value: string): string => {
  // HTML labels are parsed in an inert document; textContent keeps even script text visible.
  const template = document.createElement('template');
  template.innerHTML = value.replace(/<br\s*\/?\s*>/giu, '\n').replace(/<\/?script\b[^>]*>/giu, tag => tag.replace(/</g, '&lt;').replace(/>/g, '&gt;'));
  return template.content.textContent ?? '';
};
async function unpack(value: string): Promise<string> {
  const bytes = Uint8Array.from(atob(value.trim()), c => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw' as CompressionFormat));
  return decodeURIComponent(await new Response(stream).text());
}
export async function readDrawio(xml: string): Promise<DrawPage[]> {
  if (/<!DOCTYPE|<!ENTITY/iu.test(xml)) throw new Error('Invalid XML');
  const doc = parse(xml); if (doc.documentElement.tagName !== 'mxfile') throw new Error('Invalid file');
  return Promise.all(Array.from(doc.documentElement.children).filter(el => el.tagName === 'diagram').map(async (page, index) => {
    let model = page.querySelector('mxGraphModel');
    if (!model) { const decoded = await unpack(page.textContent ?? ''); if (/<!DOCTYPE|<!ENTITY/iu.test(decoded)) throw new Error('Invalid XML'); model = parse(decoded).documentElement; }
    if (model.tagName !== 'mxGraphModel') throw new Error('Invalid page');
    const cells = Array.from(model.querySelectorAll('mxCell')).map(cell => {
      const style: Record<string, string> = {}; for (const part of (cell.getAttribute('style') ?? '').split(';')) { const at = part.indexOf('='); if (at >= 0) style[part.slice(0, at)] = part.slice(at + 1); else if (part) style[part] = '1'; }
      const geo = Array.from(cell.children).find(el => el.tagName === 'mxGeometry');
      const points = geo ? Array.from(geo.querySelectorAll('mxPoint')).map(p => ({ x: num(p.getAttribute('x')), y: num(p.getAttribute('y')) })) : [];
      return { id: cell.getAttribute('id') ?? '', parent: cell.getAttribute('parent') ?? '', source: cell.getAttribute('source') ?? '', target: cell.getAttribute('target') ?? '', label: text(cell.getAttribute('value') ?? ''), style, vertex: cell.getAttribute('vertex') === '1', edge: cell.getAttribute('edge') === '1', x: num(geo?.getAttribute('x') ?? null), y: num(geo?.getAttribute('y') ?? null), width: num(geo?.getAttribute('width') ?? null), height: num(geo?.getAttribute('height') ?? null), points };
    });
    return { name: page.getAttribute('name') || `Page ${index + 1}`, cells };
  }));
}
