export type OneLineState =
  | { at: 'idle' }
  | { at: 'working'; step: string }
  | { at: 'compare'; runId: string; options: { id: string; title: string; preview: string }[] }
  | { at: 'link'; url: string; endsAt: string }
  | { at: 'needs-human'; what: string; next: string };

type Event = { kind: string } & Record<string, unknown>;

const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const invalid: OneLineState = { at: 'needs-human', what: 'The response was incomplete.', next: 'Try again or check the run.' };

/** Transitions only on explicit, complete results; unknown events leave the current state alone. */
export function nextState(state: OneLineState, event: Event): OneLineState {
  if (event.kind === 'reset') return { at: 'idle' };
  if (event.kind === 'failure') {
    return text(event.what) && text(event.next)
      ? { at: 'needs-human', what: event.what, next: event.next }
      : invalid;
  }
  if (event.kind === 'start' && (state.at === 'idle' || state.at === 'needs-human' || state.at === 'link')) {
    return { at: 'working', step: 'Planning' };
  }
  if (event.kind === 'progress' && state.at === 'working') {
    return text(event.step) ? { at: 'working', step: event.step } : invalid;
  }
  if (event.kind === 'compare' && state.at === 'working') {
    if (!text(event.runId) || !Array.isArray(event.options) || event.options.length !== 2) return invalid;
    const options = event.options;
    if (!options.every((option: unknown) => {
      if (!option || typeof option !== 'object') return false;
      const item = option as Record<string, unknown>;
      return text(item.id) && text(item.title) && text(item.preview);
    }) || options[0].id === options[1].id) return invalid;
    return { at: 'compare', runId: event.runId, options: options.map(({ id, title, preview }) => ({ id, title, preview })) };
  }
  if (event.kind === 'choose' && state.at === 'compare') {
    return text(event.id) && state.options.some(option => option.id === event.id)
      ? { at: 'working', step: 'Preparing your link' }
      : invalid;
  }
  if (event.kind === 'link' && state.at === 'working') {
    return text(event.url) && text(event.endsAt)
      ? { at: 'link', url: event.url, endsAt: event.endsAt }
      : invalid;
  }
  return state;
}
