import policy from '../../graphs/policies/desktop-browser-policy.js';

const { credential_recipe: limits } = policy as { credential_recipe: Record<string, number> };
const clamp = (n: number, min: number, max: number) =>
  Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : min;
export const maxSteps = clamp(limits.max_steps, 1, 256);
export const waitMs = clamp(limits.handoff_wait_ms, 1000, 3600000);
export const pollMs = clamp(limits.poll_ms, 100, 10000);

// Runs only in a dedicated isolated world. No values, labels, URLs or arbitrary CSS.
export const startDemo = `(() => {
  globalThis.finishDemo?.();
  const steps = [];
  const controller = new AbortController();
  let timer;
  const stop = () => { clearTimeout(timer); controller.abort(); delete globalThis.finishDemo; };
  timer = setTimeout(stop, ${waitMs});
  globalThis.finishDemo = () => { stop(); return steps; };
  function observe(event) {
    if (!event.isTrusted) return;
    const el = event.target.closest('button,a,input,textarea,[data-el]');
    if (!el) return;
    const formField = el.matches('input,textarea');
    const field = formField || el.isContentEditable;
    if (field && ((formField && !el.matches('textarea,input[type=text],input:not([type])')) ||
        /(?:password|one-time-code|cc-)/i.test(el.getAttribute('autocomplete') || ''))) return stop();
    if (field && event.type === 'click') return;
    const target = el.getAttribute('data-el');
    if (!target || !/^[A-Za-z][\\w.-]*$/.test(target) ||
        document.querySelectorAll('[data-el="' + target + '"]').length !== 1 ||
        (formField && !el.matches('textarea,input[type=text],input:not([type])'))) return stop();
    const verb = field ? 'type' : 'click';
    if (field && steps.at(-1)?.verb === verb && steps.at(-1).target === target) return;
    if (steps.length >= ${maxSteps}) return stop();
    steps.push({ verb, target });
  }
  for (const type of ['click','input']) addEventListener(type, observe, { capture: true, signal: controller.signal });
  return true;
})()`;
