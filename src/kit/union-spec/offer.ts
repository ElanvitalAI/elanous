import type { AloneRules } from './schema.js';

/** The measured choices for a decision. No work is started by making this value. */
export function decisionOffer(way: string, question: string, rules: AloneRules) {
  const minutes = rules.pattern_minutes[way];
  if (!Number.isFinite(minutes) || minutes! <= 0) return null;
  return {
    way, reason: 'This decision may warrant a second view.',
    minutes: { alone: rules.minutes, way: minutes! },
    question, about: 'How should this be answered?', many: false,
    choices: [
      { name: `Answer alone · about ${rules.minutes} min`, why: 'One model answers.' },
      { name: `${way === 'group-chat' ? 'Debate' : 'Answer with a checker'} · about ${minutes} min`, why: way === 'group-chat' ? 'Discuss the competing sides.' : 'A second model checks the answer.' },
    ],
  };
}
