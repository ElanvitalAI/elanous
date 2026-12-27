import words from '../../../../graphs/policies/booth-studio-strings/weave-run.yaml';
import { createConcepts, conceptPolicy, type Brief, type ConceptPlan } from './concept-3up.js';
import { handleExportViewsEvent, type BoothExportView, type BoothStudioPolicy, type StudioState } from './booth-model.js';
import { requestPromo, promoDialogStyle, promoHeadingStyle, promoLabelStyle, promoInputStyle, promoControlsStyle } from './promo-kit-view.js';
import type { PromoFacts } from './promo-kit.js';
import type { SaveResult } from './downloads.js';

type Locale = 'en' | 'ko';
export type WeaveInput = { brief: string; event: string; dates: string; place: string; booth_no: string; line: string; concept?: string; photo?: File; from?: 'render' | 'promo' };
type ConceptRequest = { id: 'concept.propose' | 'concept.choose'; args: Record<string, unknown>; signal?: AbortSignal; reply: (value: Record<string, unknown>) => void };
export interface WeaveRunDeps {
  policy: BoothStudioPolicy;
  state(): StudioState;
  renderPng(view: BoothExportView): Promise<Blob>;
  saveAll(files: readonly { data: Blob; name: string }[]): Promise<SaveResult>;
  concept(request: Omit<ConceptRequest, 'reply'>): Promise<Record<string, unknown>>;
  promo(facts: PromoFacts, signal?: AbortSignal): Promise<boolean>;
  attachPhoto?(file: File): Promise<boolean>;
  onStep?(step: 'concepts' | 'applying' | 'rendering' | 'promo'): void;
  onCheckpoint?(step: 'concept' | 'renders'): void;
  wake(): void;
}

/** Local-only path: sample concept plans, local renders and the existing promo exporter. */
export async function runPavilionWeave(input: WeaveInput, deps: WeaveRunDeps, signal?: AbortSignal) {
  const check = () => signal?.throwIfAborted();
  const brief: Brief = { event: input.event, area: input.place, tone: input.brief, requirements: input.brief };
  if ([input.brief, input.event, input.dates, input.place, input.booth_no, input.line].some(value => !value?.trim())) return { code: 'input' };
  try {
    check();
    let conceptCount: number | undefined;
    if (!input.from) {
      deps.onStep?.('concepts');
      const made = await createConcepts(brief, {}, brief, deps.state().dims);
      check();
      const plans: ConceptPlan[] = made.cards.map(card => card.plan);
      if (plans.length !== conceptPolicy.axes.length) return { code: 'input' };
      conceptCount = plans.length;
      const proposed = await deps.concept({ id: 'concept.propose', args: { brief, plans }, signal });
      if ('code' in proposed || !Array.isArray(proposed.ids)) return { code: 'input' };
      const [first] = proposed.ids;
      const chosen = input.concept ?? first;
      if (typeof chosen !== 'string' || !proposed.ids.includes(chosen)) return { code: 'input' };
      check();
      deps.onStep?.('applying');
      const applied = await deps.concept({ id: 'concept.choose', args: { id: chosen }, signal });
      if ('code' in applied) return { code: 'input' };
      check();
      if (input.photo && (!deps.attachPhoto || !await deps.attachPhoto(input.photo))) return { code: 'input' };
      check();
      deps.onCheckpoint?.('concept');
    }
    let renderCount: number | undefined;
    if (input.from !== 'promo') {
      deps.onStep?.('rendering');
      const result = handleExportViewsEvent({ type: 'booth.export-views.requested', dims: deps.state().dims, now: new Date() }, deps.policy);
      if (!result.ok || result.plan.length !== deps.policy.export.views.length) return { code: 'input' };
      const files: { data: Blob; name: string }[] = [];
      for (const view of result.plan) { check(); files.push({ data: await deps.renderPng(view), name: view.fileName }); }
      check();
      const saved = await deps.saveAll(files);
      if (saved.saved !== saved.asked || saved.asked !== files.length) return { code: 'save' };
      renderCount = files.length;
      check();
      deps.onCheckpoint?.('renders');
    }
    deps.onStep?.('promo');
    const facts: PromoFacts = { event: input.event, dates: input.dates, place: input.place, booth_no: input.booth_no, line: input.line, link: '' };
    if (!await deps.promo(facts, signal)) return { code: 'save' };
    check();
    deps.wake();
    return { ready: true, ...(conceptCount === undefined ? {} : { concepts: conceptCount }), ...(renderCount === undefined ? {} : { renders: renderCount }) };
  } catch { return { code: signal?.aborted ? 'app-timeout' : 'input' }; }
}

export function mountWeaveRun(options: Omit<WeaveRunDeps, 'concept' | 'promo'> & { locale(): Locale; translate(key: string): string }) {
  const tr = (key: keyof typeof words.locales.en) => words.locales[options.locale()][key];
  const concept = (request: Omit<ConceptRequest, 'reply'>) => new Promise<Record<string, unknown>>(resolve => {
    if (request.signal?.aborted) return resolve({ code: 'app-timeout' });
    const abort = () => resolve({ code: 'app-timeout' });
    request.signal?.addEventListener('abort', abort, { once: true });
    window.dispatchEvent(new CustomEvent('booth-concept-command', { detail: { ...request, reply(result: Record<string, unknown>) {
      request.signal?.removeEventListener('abort', abort); resolve(result);
    } } }));
  });
  const button = document.createElement('button');
  const dialog = document.createElement('dialog');
  const title = document.createElement('h2');
  const form = document.createElement('form');
  const controls = document.createElement('div');
  const select = document.createElement('select');
  const status = document.createElement('p');
  const explanation = document.createElement('small');
  const submit = document.createElement('button');
  const update = document.createElement('button');
  const stop = document.createElement('button');
  const resume = document.createElement('button');
  const close = document.createElement('button');
  const names = ['brief', 'event', 'dates', 'place', 'booth_no', 'line'] as const;
  const keys = { brief: 'weave-run.brief', event: 'weave-run.event', dates: 'weave-run.dates', place: 'weave-run.place', booth_no: 'weave-run.booth', line: 'weave-run.line' } as const;
  const fields = new Map(names.map(name => {
    const label = document.createElement('label');
    label.className = 'promo-field'; label.style.cssText = promoLabelStyle;
    const caption = document.createElement('span');
    const field = document.createElement('input');
    field.name = name; field.required = true; field.style.cssText = promoInputStyle;
    label.append(caption, field); form.append(label);
    return [name, { caption, field }] as const;
  }));
  const conceptLabel = document.createElement('label'); const conceptCaption = document.createElement('span');
  const photoLabel = document.createElement('label'); const photoCaption = document.createElement('span');
  const photo = document.createElement('input'); photo.type = 'file'; photo.accept = 'image/png,image/jpeg';
  photoLabel.className = conceptLabel.className = 'promo-field'; photoLabel.style.cssText = promoLabelStyle; photo.style.cssText = promoInputStyle; photoLabel.append(photoCaption, photo); form.append(photoLabel);
  conceptLabel.style.cssText = promoLabelStyle; select.style.cssText = promoInputStyle;
  conceptLabel.append(conceptCaption, select); form.append(conceptLabel);
  for (const axis of conceptPolicy.axes) { const option = document.createElement('option'); option.value = axis.axis; option.textContent = options.translate(axis.name); select.append(option); }
  status.setAttribute('role', 'status'); title.id = 'weave-run-title'; dialog.setAttribute('aria-labelledby', title.id);
  dialog.id = 'weave-run'; dialog.className = 'promo-dialog'; form.className = 'promo-form'; controls.className = 'promo-controls'; dialog.style.cssText = promoDialogStyle; title.style.cssText = promoHeadingStyle; controls.style.cssText = promoControlsStyle;
  close.type = 'button'; close.onclick = () => dialog.close(); update.type = stop.type = resume.type = 'button';
  update.disabled = stop.disabled = resume.disabled = true;
  update.hidden = stop.hidden = resume.hidden = true;
  controls.append(submit, update, stop, resume, close); form.append(controls, status, explanation); dialog.append(title, form); document.body.append(dialog);
  document.querySelector('#open-render-export')?.before(button);
  const localize = () => {
    button.textContent = tr('weave-run.open'); title.textContent = tr('weave-run.title');
    for (const name of names) fields.get(name)!.caption.textContent = tr(keys[name]);
    conceptCaption.textContent = tr('weave-run.concept'); submit.textContent = tr('weave-run.run'); close.textContent = tr('weave-run.close');
    update.textContent = tr('weave-run.update');
    stop.textContent = tr('weave-run.stop'); resume.textContent = tr('weave-run.resume');
    photoCaption.textContent = tr('weave-run.photo');
    explanation.textContent = `${tr('weave-run.filmUnavailable')} ${tr('weave-run.proposalUnavailable')}`;
    for (const [index, axis] of conceptPolicy.axes.entries()) select.options[index]!.textContent = options.translate(axis.name);
  };
  localize();
  document.querySelector('#language')?.addEventListener('change', localize);
  button.onclick = () => { localize(); dialog.showModal(); };
  let busy = false;
  let checkpoint: 'concept' | 'renders' | undefined;
  let lastInput: WeaveInput | undefined;
  let controller: AbortController | undefined;
  const log = (action: string) => {
    console.info(`[booth-studio] ${action}`);
    (window as Window & { elanousBooth3d?: { logConcept?(action: string): void } }).elanousBooth3d?.logConcept?.(action);
  };
  const run = (input: WeaveInput, signal?: AbortSignal) => runPavilionWeave(input, { ...options, concept,
    onStep: step => { status.textContent = tr(`weave-run.${step}`); options.wake(); },
    onCheckpoint: step => { checkpoint = step; },
    promo: (facts, active) => requestPromo(facts, 'picture-first', active) }, signal);
  const execute = async (input: WeaveInput, signal?: AbortSignal) => {
    if (busy) return { code: 'app-busy' };
    if (input.from === 'render' && !checkpoint || input.from === 'promo' && checkpoint !== 'renders') return { code: 'input' };
    if (!input.from) checkpoint = undefined;
    else if (input.from === 'render') checkpoint = 'concept';
    lastInput = input;
    controller = new AbortController();
    const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    busy = true; submit.disabled = update.disabled = resume.disabled = true; stop.disabled = false;
    stop.hidden = false; update.hidden = resume.hidden = true; status.textContent = tr('weave-run.working');
    log('weave started');
    try {
      const result = await run(input, active);
      resume.disabled = 'ready' in result;
      resume.hidden = resume.disabled;
      status.textContent = tr('ready' in result ? 'weave-run.done' : 'weave-run.failed');
      log(`weave ${'ready' in result ? 'completed' : 'failed'}`);
      return result;
    } finally { busy = false; controller = undefined; stop.disabled = true; stop.hidden = true; submit.disabled = false; update.disabled = !checkpoint; update.hidden = update.disabled; options.wake(); }
  };
  const values = () => Object.fromEntries(names.map(name => [name, fields.get(name)!.field.value])) as Omit<WeaveInput, 'concept' | 'photo' | 'from'>;
  form.onsubmit = event => {
    event.preventDefault();
    const [file] = photo.files ?? [];
    void execute({ ...values(), concept: select.value, photo: file });
  };
  update.onclick = () => { void execute({ ...values(), from: 'render' }); };
  stop.onclick = () => controller?.abort();
  resume.onclick = () => { if (lastInput) void execute({ ...lastInput, from: checkpoint === 'renders' ? 'promo' : checkpoint === 'concept' ? 'render' : undefined }); };
  window.addEventListener('pavilion-weave-command', (event: Event) => {
    const detail = (event as CustomEvent<{ input: Omit<WeaveInput, 'photo'> & { photo?: string }; photo?: { name: string; bytes: Uint8Array }; locale?: Locale; signal?: AbortSignal; reply(result: Record<string, unknown>): void }>).detail;
    if (detail) {
      localize();
      for (const name of names) fields.get(name)!.field.value = detail.input[name];
      if (detail.input.concept) select.value = detail.input.concept;
      if (!dialog.open) dialog.showModal();
      const file = detail.photo ? new File([new Uint8Array(detail.photo.bytes)], detail.photo.name,
        { type: /\.png$/iu.test(detail.photo.name) ? 'image/png' : 'image/jpeg' }) : undefined;
      void execute({ ...detail.input, photo: file }, detail.signal).then(result => detail.reply('ready' in result
      ? { ...result, proposal: words.locales[detail.locale ?? options.locale()]['weave-run.proposalUnavailable'],
        tour: words.locales[detail.locale ?? options.locale()]['weave-run.filmUnavailable'] }
      : result));
    }
  });
}
