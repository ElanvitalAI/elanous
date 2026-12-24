import pack from '../../../../graphs/policies/booth-studio-proposal.yaml';
import strings from '../../../../graphs/policies/booth-studio-strings/proposal.yaml';
import { t as say } from './booth-strings.js';
import { proposalFacts, proposalTotal } from './proposal.js';
import type { BoothStudioPolicy, StudioState } from './booth-model.js';
import type { PropState } from './gen3d-props.js';

type Locale = 'en' | 'ko';
declare global { interface Window { boothProposal: { save(html: string): Promise<{ ok: boolean; path?: string }> } } }
type Facts = ReturnType<typeof proposalFacts>;
export interface ProposalInput {
  facts: Facts; locale: Locale; title: string; client: string; concept: string; notes: string;
  views: readonly string[]; prices: Readonly<Record<string, number>>; date?: string; panelImages?: Readonly<Record<string, string>>; logo?: string; primary?: string;
}
const esc = (text: unknown) => String(text).replace(/[&<>"']/gu, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const number = (value: number) => Number(value.toFixed(2)).toLocaleString('en');
const tr = (locale: Locale, key: string) => (strings.locales[locale] as Record<string, string>)[`proposal.${key}`] ?? key;
const panelName = (locale: Locale, id: string) => { const key = `panel.${id}`, name = say(locale, key); return name === key ? id : name; };
const safeImage = (src: string) => /^data:image\/(?:png|jpeg);base64,[a-z\d+/=]+$/iu.test(src) ? src : '';

/** The day on this computer's clock (the world's day is still yesterday in the Korean morning). */
export const localDay = (now: Date): string => [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, '0')).join('-');

export function quantityRows(f: Facts, locale: Locale): { label: string; detail: string; key: string; quantity: number }[] {
  const rows = [
    { label: tr(locale, 'floor'), detail: `${number(f.floorAreaM2)} m²`, key: 'floor', quantity: 1 },
    { label: tr(locale, 'walls'), detail: `${number(f.wallAreaM2)} m²`, key: 'walls', quantity: 1 },
    { label: tr(locale, 'fascia'), detail: `${number(f.fasciaLengthM)} m`, key: 'fascia', quantity: 1 },
  ];
  const grouped = new Map<string, { label: string; detail: string; key: string; quantity: number }>();
  const add = (key: string, label: string, detail: string) => { const item = grouped.get(key); if (item) item.quantity++; else grouped.set(key, { key, label, detail, quantity: 1 }); };
  for (const p of f.panels) { const detail = `${number(p.widthMm)} × ${number(p.heightMm)} mm`; add(`panel:${detail}`, tr(locale, 'panels'), detail); }
  for (const p of f.furniture) { const detail = `${number(p.widthMm)} × ${number(p.depthMm)} × ${number(p.heightMm)} mm`; add(`prop:${p.kind}:${detail}`, p.name, detail); }
  return [...rows, ...grouped.values()];
}

/** The same self-contained document is used for preview and Electron printing. */
export function proposalHtml(input: ProposalInput): string {
  const { facts: f, locale: l } = input;
  const t = (key: string) => esc(tr(l, key));
  const img = (src: string, alt: string) => safeImage(src) ? `<img src="${safeImage(src)}" alt="${esc(alt)}">` : '';
  const dims = `${number(f.dimsMm.width)} × ${number(f.dimsMm.depth)} × ${number(f.dimsMm.height)} mm`;
  const rows = quantityRows(f, l);
  const pages = [] as string[];
  const section = (body: string) => `<section class="sheet">${body}</section>`;
  pages.push(section(`<div class="cover"><div><p class="eyebrow">PAVILION / PROPOSAL</p><h1>${esc(input.title)}</h1><p>${esc(input.client)}</p><p>${esc(input.date ?? "")}</p><p>${dims}</p>${img(input.logo ?? "", "Logo")}</div>${img(input.views[0] ?? '', 'Booth')}</div>`));
  pages.push(section(`<h2>${t('concept')}</h2><p class="concept">${esc(input.concept).replace(/\n/gu, '<br>')}</p><div class="views">${input.views.map((v, i) => img(v, `${tr(l, 'views')} ${i + 1}`)).join('')}</div>`));
  const w = f.dimsMm.width, d = f.dimsMm.depth, h = f.dimsMm.height;
  const drawing = (front: boolean) => {
    const height = front ? Math.max(h, ...f.parts.map(part => part.center[1]! + part.size[1]! / 2)) : d;
    const scale = Math.min(360 / w, 155 / height);
    const box = (x: number, y: number, width: number, depth: number, id: string) => `<rect data-part="${esc(id)}" x="${250 + (x - width / 2) * scale}" y="${185 - (y + depth / 2) * scale}" width="${width * scale}" height="${depth * scale}"/>`;
    // The floor is not a wall. Overhead signs likewise must not close a plan's open side.
    const parts = f.parts.filter(part => part.id !== 'floor' && (front || !['fascia-board', 'hanging-sign'].includes(part.id))).map(part => front
      ? box(part.center[0]!, part.center[1]!, part.size[0]!, part.size[1]!, part.id)
      : box(part.center[0]!, part.center[2]! + d / 2, part.size[0]!, part.size[2]!, part.id)).join('');
    const props = front ? '' : f.furniture.map(item => box(item.xMm, item.zMm + d / 2, item.widthMm, item.depthMm, item.id)).join('');
    return parts + props;
  };
  pages.push(section(`<h2>${t('plan')}</h2><div class="plans"><div><h3>${t('planView')}</h3><svg viewBox="-50 0 550 240" role="img">${drawing(false)}<path d="M70 200H430 M55 30V185"/><text x="250" y="222">${number(w)} mm</text><text x="10" y="112">${number(d)} mm</text></svg></div><div><h3>${t('frontView')}</h3><svg viewBox="-50 0 550 240" role="img">${drawing(true)}<path d="M70 200H430 M55 30V185"/><text x="250" y="222">${number(w)} mm</text><text x="10" y="112">${number(h)} mm</text></svg></div></div>`));
  pages.push(section(`<h2>${t('panels')}</h2>${f.panels.length ? `<div class="panel-grid">${f.panels.map(p => `<article>${img(input.panelImages?.[p.id] ?? "", p.kind)}<strong>${esc(panelName(l, p.id))}</strong><p>${number(p.widthMm)} × ${number(p.heightMm)} mm</p></article>`).join('')}</div>` : `<p>${t('noPanels')}</p>`}`));
  const batches: (typeof rows)[] = [];
  let batch: typeof rows = [];
  let lines = 0;
  for (const row of rows) {
    const weight = Math.max(1, Math.ceil([...row.label].length / pack.label_chars_per_line));
    if (batch.length && lines + weight > pack.page_rows) { batches.push(batch); batch = []; lines = 0; }
    batch.push(row); lines += weight;
  }
  if (batch.length) batches.push(batch);
  const total = proposalTotal(rows.map(row => ({ quantity: row.quantity, price: input.prices[row.key] })));
  for (const [i, batch] of batches.entries()) {
    pages.push(section(`<h2>${t('quantities')}</h2><table><thead><tr><th></th><th></th><th>${t('count')}</th><th>${t('price')}</th></tr></thead><tbody>${batch.map(row => `<tr><td>${esc(row.label)}</td><td>${esc(row.detail)}</td><td>${row.quantity}</td><td>${input.prices[row.key] === undefined ? '' : number(input.prices[row.key]!)}</td></tr>`).join('')}</tbody></table>${i === batches.length - 1 ? `<p>${t('lampsUnknown')}</p><p class="total">${t('total')}: ${total === undefined ? '' : number(total)}</p>` : ''}`));
  }
  pages.push(section(`<h2>${t('notes')}</h2><p>${esc(input.notes).replace(/\n/gu, '<br>')}</p><p class="muted">${t('assumption')}</p>`));
  const primary = /^#[0-9a-f]{6}$/iu.test(input.primary ?? '') ? input.primary : '#4770a9';
  return `<!doctype html><html lang="${l}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>@page{size:A4 landscape;margin:0}*{box-sizing:border-box}body{margin:0;font-family:Arial,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;color:#17233a;background:#e9edf2}.sheet{width:297mm;height:210mm;padding:16mm 19mm;background:white;page-break-after:always;overflow:hidden}.sheet:last-child{page-break-after:auto}h1{font-size:34pt;line-height:1.1;overflow-wrap:anywhere;white-space:pre-line}h2{font-size:24pt;margin:0 0 12mm}h3{font-size:11pt}.eyebrow{letter-spacing:.18em;color:${primary}}.cover{height:100%;display:grid;grid-template-columns:1fr 1.15fr;gap:12mm;align-items:center}.cover img{width:100%;max-height:155mm;object-fit:contain}.cover div img{max-width:35mm;max-height:18mm;object-fit:contain}.concept{font-size:15pt;white-space:normal;line-height:1.5}.views{display:grid;grid-template-columns:repeat(3,1fr);gap:5mm;margin-top:12mm}.views img{width:100%;max-height:90mm;object-fit:contain}.plans{display:grid;grid-template-columns:1fr 1fr;gap:8mm}svg{width:100%;fill:none;stroke:#30435e;stroke-width:2}svg text{fill:#30435e;stroke:none;font:16px sans-serif;text-anchor:middle}.panel-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:5mm}.panel-grid article{padding:5mm;border:1px solid #dbe2ec}.panel-grid img{display:block;width:100%;height:35mm;object-fit:contain}table{width:100%;border-collapse:collapse;font-size:12pt}th,td{padding:4mm;text-align:left;border-bottom:1px solid #dbe2ec}td{overflow-wrap:anywhere}td:last-child,th:last-child{text-align:right}.total{text-align:right;font-weight:bold}.muted{color:#66758b;margin-top:15mm}@media screen{.sheet{width:100%;height:auto;aspect-ratio:297/210;padding:5.4% 6.4%;margin:0 auto 12px;box-shadow:0 2px 12px #0002}}</style></head><body>${pages.join('')}</body></html>`;
}

export interface ProposalViewDeps {
  state(): StudioState; props(): PropState; policy: BoothStudioPolicy; locale(): Locale;
  capture(): Promise<readonly Blob[]>;
  panelImage?(id: string): string;
  brand?(): { logo?: string; primary?: string };
  save(html: string): Promise<{ ok: boolean; path?: string }>;
}
const dataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsDataURL(blob); });
export function mountProposalView(container: HTMLElement, deps: ProposalViewDeps): void {
  const button = document.createElement('button');
  const dialog = document.createElement('dialog');
  dialog.id = 'proposal'; dialog.style.cssText = 'width:min(1280px,calc(100vw - 48px));max-width:none;height:calc(100vh - 48px);max-height:calc(100vh - 48px);padding:22px;border:1px solid #dce2ea;border-radius:16px;box-shadow:0 24px 80px #10182840';
  dialog.innerHTML = `<style>dialog#proposal label{display:grid;gap:4px;margin-bottom:8px}dialog#proposal input,dialog#proposal textarea{font:inherit;padding:6px;width:100%;box-sizing:border-box}dialog#proposal button{padding:8px}dialog#proposal [data-prices] label{font-size:12px}</style><form style="display:grid;grid-template-columns:minmax(240px,1fr) 3fr;gap:16px;height:100%"><div style="display:flex;flex-direction:column;min-height:0;gap:8px"><div style="overflow:auto;flex:1;min-height:0"><label data-label="title"><textarea name="title" rows="3" required></textarea></label><label data-label="client"><input name="client"></label><label data-label="date"><input name="date" type="date"></label><label data-label="concept"><textarea name="concept" rows="4"></textarea></label><label data-label="notes"><textarea name="notes" rows="4"></textarea></label><div data-prices></div></div><button type="button" data-action="preview"></button><button type="button" data-action="save"></button><button type="button" data-action="close"></button><p role="status" style="margin:0"></p></div><iframe title="Proposal preview" sandbox style="width:100%;height:100%;border:1px solid #ddd"></iframe></form>`;
  container.insertBefore(button, container.querySelector('.tour-download')); document.body.append(dialog);
  const form = dialog.querySelector('form')!;
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement;
  const status = dialog.querySelector('[role=status]')!;
  const iframe = dialog.querySelector('iframe')!;
  let images: string[] = [];
  let html = '';
  field('title').maxLength = pack.title_max_length; field('client').maxLength = pack.client_max_length;
  field('concept').maxLength = pack.concept_max_length; field('notes').maxLength = pack.notes_max_length;
  field('date').value = localDay(new Date());
  let defaultConcept = tr(deps.locale(), 'defaultConcept');
  field('concept').value = defaultConcept;
  const translate = () => { const l = deps.locale(); button.textContent = tr(l, 'open'); for (const node of dialog.querySelectorAll<HTMLElement>('[data-label]')) { let label = node.querySelector('span'); if (!label) { label = document.createElement('span'); node.prepend(label); } label.textContent = tr(l, node.dataset.label!); } for (const node of dialog.querySelectorAll<HTMLElement>('[data-action]')) node.textContent = tr(l, node.dataset.action!); };
  const make = (overrides?: { title: string; client: string; language: Locale }) => {
    const prices: Record<string, number> = {};
    for (const el of dialog.querySelectorAll<HTMLInputElement>('[data-price]')) if (el.value !== '' && Number.isFinite(el.valueAsNumber) && el.valueAsNumber >= 0) prices[el.dataset.price!] = el.valueAsNumber;
    const facts = proposalFacts(deps.state(), deps.props(), deps.policy);
    html = proposalHtml({ facts, locale: overrides?.language ?? deps.locale(), title: overrides?.title ?? field('title').value, client: overrides?.client ?? field('client').value, date: field('date').value, concept: overrides && field('concept').value === defaultConcept ? tr(overrides.language, 'defaultConcept') : field('concept').value, notes: field('notes').value, views: images, prices, panelImages: Object.fromEntries(facts.panels.map(p => [p.id, deps.panelImage?.(p.assetId) ?? ''])), ...deps.brand?.() });
    iframe.srcdoc = html;
  };
  button.onclick = async () => { translate(); dialog.showModal(); status.textContent = tr(deps.locale(), 'preparing'); try { images = await Promise.all((await deps.capture()).map(dataUrl)); const facts = proposalFacts(deps.state(), deps.props(), deps.policy); const entries = quantityRows(facts, deps.locale()).map(row => ({ id: row.key, name: `${row.label} · ${row.detail} × ${row.quantity}` })); const area = dialog.querySelector('[data-prices]')!; const previous = new Map([...area.querySelectorAll<HTMLInputElement>('[data-price]')].map(input => [input.dataset.price!, input.value])); area.replaceChildren(...entries.map(entry => { const label = document.createElement('label'); label.textContent = `${entry.name} · ${tr(deps.locale(), 'price')} `; const input = document.createElement('input'); input.type = 'number'; input.min = '0'; input.step = 'any'; input.dataset.price = entry.id; input.value = previous.get(entry.id) ?? ''; label.append(input); return label; })); make(); status.textContent = ''; } catch { status.textContent = tr(deps.locale(), 'failed'); } };
  dialog.querySelector<HTMLButtonElement>('[data-action=preview]')!.onclick = () => make();
  dialog.querySelector<HTMLButtonElement>('[data-action=close]')!.onclick = () => dialog.close();
  dialog.querySelector<HTMLButtonElement>('[data-action=save]')!.onclick = async () => { if (!form.checkValidity()) { status.textContent = tr(deps.locale(), 'invalid'); return; } make(); try { const result = await deps.save(html); status.textContent = result.ok && result.path ? `${tr(deps.locale(), 'saved')} ${result.path}` : tr(deps.locale(), 'failed'); } catch { status.textContent = tr(deps.locale(), 'failed'); } };
  (window as Window & { boothProposalMake?: (args: { title: string; client: string; language: Locale }) => Promise<{ ok: boolean; path?: string }> }).boothProposalMake = async args => {
    images = await Promise.all((await deps.capture()).map(dataUrl));
    make(args);
    return deps.save(html);
  };
  document.getElementById('language')?.addEventListener('change', () => {
    const next = tr(deps.locale(), 'defaultConcept');
    if (field('concept').value === defaultConcept) field('concept').value = next;
    defaultConcept = next;
    translate();
  });
  translate();
}
