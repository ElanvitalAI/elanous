import words from '../../../../graphs/policies/booth-studio-strings/promo.yaml';
import { PromoProblem, paintPromo, promoPieces, promoPolicy, type PromoDesign, type PromoFacts, type PromoPiece, type PromoStyle } from './promo-kit.js';
import { printPngDensity } from './panel-graphic.js';
import type { BrandKit } from './brand-kit.js';
import type { SaveResult } from './downloads.js';

export const promoDialogStyle = 'width:min(1280px,calc(100vw - 48px));max-width:none;max-height:calc(100vh - 48px);padding:20px';
export const promoHeadingStyle = 'margin:0 0 16px';
export const promoLabelStyle = 'display:grid;gap:4px;margin-bottom:12px';
export const promoInputStyle = 'width:100%';
export const promoControlsStyle = 'display:flex;gap:8px;flex-wrap:wrap';

interface Options {
  locale(): 'en' | 'ko';
  brand(): { kit: BrandKit; logo?: CanvasImageSource | null };
  renderPng(): Promise<Blob>;
  /** Resolves when the window has told how many files are really on the disk. */
  saveAll(files: readonly { data: Blob; name: string }[]): Promise<SaveResult>;
  /** The folder inside Downloads, as the person sees it. */
  folder: string;
  wake(): void;
}
const fields = ['event', 'dates', 'place', 'booth_no', 'line', 'link'] as const;
const failure = (error: unknown): string => error instanceof PromoProblem ? `failed.${error.reason}` : 'failed';
const styles: PromoStyle[] = ['picture-first', 'type-first', 'colour-blocks'];
let command: ((facts: PromoFacts, style: PromoStyle, signal?: AbortSignal) => Promise<boolean>) | undefined;
export async function requestPromo(facts: PromoFacts, style: PromoStyle, signal?: AbortSignal): Promise<boolean> {
  return command ? command(facts, style, signal) : false;
}

/** A one-page PDF whose image fills the bleed-inclusive media box. */
export async function promoPdf(canvas: HTMLCanvasElement, piece: PromoPiece): Promise<Blob> {
  if (!piece.trimMm) throw new Error('Not a print piece');
  const jpeg = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('Image encoding failed')), 'image/jpeg', 0.95));
  const image = new Uint8Array(await jpeg.arrayBuffer());
  const points = (mm: number) => mm / promoPolicy.mm_per_inch * 72;
  const width = points(piece.trimMm[0] + 2 * piece.bleedMm), height = points(piece.trimMm[1] + 2 * piece.bleedMm);
  const chunks: Uint8Array<ArrayBuffer>[] = []; let size = 0;
  const add = (value: string | Uint8Array<ArrayBuffer>) => { const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value; chunks.push(bytes); size += bytes.length; };
  const offsets: number[] = [];
  const obj = (n: number, data: string) => { offsets[n] = size; add(`${n} 0 obj\n${data}\nendobj\n`); };
  add('%PDF-1.4\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  const bleed = points(piece.bleedMm);
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /TrimBox [${bleed} ${bleed} ${width - bleed} ${height - bleed}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  offsets[4] = size; add(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.length} >>\nstream\n`); add(image); add('\nendstream\nendobj\n');
  const stream = `q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`;
  obj(5, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  const xref = size; add('xref\n0 6\n0000000000 65535 f \n');
  for (let i = 1; i <= 5; i++) add(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  add(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, { type: 'application/pdf' });
}

export function mountPromoKit(options: Options): void {
  const button = document.createElement('button');
  const dialog = document.createElement('dialog');
  button.id = 'open-promo-kit'; dialog.id = 'promo-kit'; dialog.classList.add('promo-dialog');
  document.querySelector('#open-render-export')?.before(button);
  dialog.style.cssText = promoDialogStyle;
  document.body.append(dialog);
  const tr = (key: string) => (words.locales[options.locale()] as Record<string, string>)[`promo.${key}`] ?? key;
  let kept: SaveResult = { saved: 0, asked: 0 };
  const statusText = () => tr(status).replace('{saved}', String(kept.saved)).replace('{asked}', String(kept.asked)).replace('{folder}', options.folder);
  let facts: PromoFacts = { event: '', dates: '', place: '', booth_no: '', line: '', link: '' };
  let style: PromoStyle = 'picture-first';
  let picture: HTMLImageElement | undefined;
  const overrides = new Map<string, Partial<PromoFacts>>();
  let status = 'empty';
  const updateButton = () => { button.textContent = tr('open'); };
  const repaint = () => {
    dialog.replaceChildren();
    const heading = document.createElement('h2'); heading.textContent = tr('title'); heading.style.cssText = promoHeadingStyle; dialog.append(heading);
    const body = document.createElement('div');
    // Without previews there is only the form: no empty half beside it.
    dialog.style.width = picture ? 'min(1280px,calc(100vw - 48px))' : 'min(440px,calc(100vw - 48px))';
    body.style.cssText = `display:grid;grid-template-columns:${picture ? 'minmax(200px,260px) ' : ''}minmax(0,1fr);gap:24px;max-height:76vh;overflow:auto;padding:2px`;
    const form = document.createElement('div'); form.className = 'promo-form';
    for (const key of fields) {
      const label = document.createElement('label'); label.className = 'promo-field'; label.style.cssText = promoLabelStyle;
      label.append(document.createTextNode(tr(key)));
      const input = document.createElement('input'); input.name = key; input.value = facts[key]; input.style.cssText = promoInputStyle;
      input.oninput = () => { facts = { ...facts, [key]: input.value }; drawPreviews(); options.wake(); console.info('[booth-studio] promo facts changed'); };
      label.append(input); form.append(label);
    }
    const select = document.createElement('select'); select.name = 'style';
    for (const s of styles) { const option = document.createElement('option'); option.value = s; option.textContent = tr(s); option.selected = s === style; select.append(option); }
    select.onchange = () => { style = select.value as PromoStyle; drawPreviews(); options.wake(); console.info('[booth-studio] promo style changed'); };
    const styleLabel = document.createElement('label'); styleLabel.className = 'promo-field'; styleLabel.style.cssText = promoLabelStyle;
    styleLabel.append(document.createTextNode(tr('style')), select); form.append(styleLabel);
    const message = document.createElement('p'); message.setAttribute('role', 'status'); message.textContent = statusText(); form.append(message);
    const controls = document.createElement('div'); controls.className = 'promo-controls'; controls.style.cssText = promoControlsStyle;
    const make = document.createElement('button'); make.textContent = tr('refresh'); if (!picture) make.className = 'primary';
    make.onclick = () => void refresh();
    const save = document.createElement('button'); save.textContent = tr('export'); save.disabled = !picture; if (picture) save.className = 'primary';
    save.onclick = () => void exportAll();
    const close = document.createElement('button'); close.textContent = tr('close'); close.onclick = () => dialog.close();
    controls.append(make, save, close); form.append(controls);
    const grid = document.createElement('div'); grid.id = 'promo-previews'; grid.style.cssText = 'display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;align-content:start';
    body.append(form, grid); dialog.append(body);
    function drawPreviews() {
      if (!picture) { grid.replaceChildren(); return; }
      const fragment = document.createDocumentFragment();
      try {
        for (const piece of promoPieces()) {
          const card = document.createElement('div'); card.style.cssText = 'min-width:0;padding:8px;border:1px solid var(--line);border-radius:10px;background:var(--bg)';
          const title = document.createElement('strong'); title.textContent = tr(piece.id); card.append(title);
          const canvas = document.createElement('canvas');
          const ratio = Math.min(1, promoPolicy.layout.preview_max_px / Math.max(piece.widthPx, piece.heightPx));
          canvas.width = Math.round(piece.widthPx * ratio); canvas.height = Math.round(piece.heightPx * ratio);
          canvas.style.cssText = 'display:block;width:100%;height:190px;object-fit:contain;background:#eceff3;margin:6px 0';
          paintPromo(canvas, piece, { facts: { ...facts, ...overrides.get(piece.id) }, style, brand: options.brand().kit, logo: options.brand().logo, image: picture });
          const edit = document.createElement('details'); const summary = document.createElement('summary'); summary.textContent = tr('edit'); edit.append(summary);
          for (const key of fields) { const label = document.createElement('label'); label.textContent = tr(key); const input = document.createElement('input'); input.value = overrides.get(piece.id)?.[key] ?? facts[key]; input.onchange = () => { overrides.set(piece.id, { ...overrides.get(piece.id), [key]: input.value }); drawPreviews(); options.wake(); console.info('[booth-studio] promo piece changed'); }; label.append(input); edit.append(label); }
          card.append(canvas, edit); fragment.append(card);
        }
        grid.replaceChildren(fragment); status = 'ready'; message.textContent = statusText(); save.disabled = false;
      } catch (error) { status = failure(error); message.textContent = statusText(); save.disabled = true; }
    }
    /** A QR code with a wrong address is worse than none: no preview and no file is made with one. */
    function checkLinks(): void {
      for (const link of new Set([facts.link, ...[...overrides.values()].flatMap(piece => piece.link ?? [])])) {
        if (link && !['http:', 'https:'].includes(URL.parse(link)?.protocol ?? '')) throw new PromoProblem('link');
      }
    }
    async function refresh(signal?: AbortSignal): Promise<boolean> {
      try {
        if (fields.slice(0, -1).some(key => !facts[key].trim())) throw new PromoProblem('missing');
        checkLinks();
        const blob = await options.renderPng(); const url = URL.createObjectURL(blob); const image = new Image(); image.src = url;
        try { await image.decode(); } finally { URL.revokeObjectURL(url); }
        if (signal?.aborted) throw new Error('Cancelled');
        picture = image; drawPreviews(); options.wake(); console.info('[booth-studio] promo preview ready'); return status === 'ready';
      } catch (error) { status = failure(error); message.textContent = statusText(); console.info('[booth-studio] promo preview failed'); return false; }
    }
    async function exportAll(signal?: AbortSignal): Promise<boolean> {
      if (!picture) return false;
      save.disabled = true;
      try {
        checkLinks();
        const files: { name: string; blob: Blob }[] = [];
        for (const piece of promoPieces()) {
          const canvas = document.createElement('canvas'); canvas.width = piece.widthPx; canvas.height = piece.heightPx;
          paintPromo(canvas, piece, { facts: { ...facts, ...overrides.get(piece.id) }, style, brand: options.brand().kit, logo: options.brand().logo, image: picture });
          const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('PNG encoding failed')), 'image/png'));
          files.push({ name: `promo-${piece.id}.png`, blob: piece.trimMm ? new Blob([printPngDensity(new Uint8Array(await png.arrayBuffer()), promoPolicy.print_dpi)], { type: 'image/png' }) : png });
          if (piece.trimMm) files.push({ name: `promo-${piece.id}.pdf`, blob: await promoPdf(canvas, piece) });
        }
        if (signal?.aborted) throw new Error('Cancelled');
        status = 'saving'; message.textContent = statusText();
        kept = await options.saveAll(files.map(file => ({ data: file.blob, name: file.name })));
        const all = kept.saved === kept.asked;
        status = all ? (kept.elsewhere ? 'savedElsewhere' : 'saved') : kept.saved ? 'savedSome' : 'savedNone'; message.textContent = statusText();
        console.info(`[booth-studio] promo export ${all ? 'ready' : 'incomplete'}`); return all;
      } catch (error) { status = failure(error); message.textContent = statusText(); console.info('[booth-studio] promo export failed'); return false; }
      finally { save.disabled = false; }
    }
    const told = status;
    drawPreviews();
    // Drawing the previews again does not undo what was said about the files.
    if (status === 'ready' && told.startsWith('saved')) { status = told; message.textContent = statusText(); }
    command = async (next, nextStyle, signal) => {
      const previous = { facts, style, picture, overrides: new Map(overrides) };
      facts = { ...next }; style = nextStyle; overrides.clear(); repaint();
      const ready = await refresh(signal); const ok = ready && await exportAll(signal);
      if (!ok) { facts = previous.facts; style = previous.style; picture = previous.picture; overrides.clear(); for (const [key, value] of previous.overrides) overrides.set(key, value); }
      repaint(); return ok;
    };
  };
  button.onclick = () => { repaint(); dialog.showModal(); console.info('[booth-studio] promo opened'); };
  document.querySelector('#language')?.addEventListener('change', () => { updateButton(); if (dialog.open) repaint(); });
  updateButton(); repaint();
}
