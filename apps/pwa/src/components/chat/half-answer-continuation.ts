/** The person sees this as their own message, so it is short. The half answer and its finished steps are already in the history the brain reads. */
export function halfAnswerContinuation(tools: readonly { id: string; name: string; state: string }[]): string {
  const ended = tools.filter(tool => tool.state !== 'running' && tool.state !== 'pending').map(tool => tool.name);
  return `Go on from where your last answer stopped.${ended.length ? ` Do not repeat the ${ended.length === 1 ? 'step' : `${ended.length} steps`} you already finished (${[...new Set(ended)].join(', ')}).` : ''}`;
}
