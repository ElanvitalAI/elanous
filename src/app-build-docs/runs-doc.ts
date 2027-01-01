import type { DocumentPlan } from './write-set.js';

/** Describe the ladder decision recorded by the planning stage, without inventing one. */
export function runsDocument(plan: DocumentPlan): string {
  const recorded = plan.assumptions.map(item => /^assumed: Step ([abc]): (.+)$/u.exec(item.statement)).find(Boolean);
  if (!recorded) return '# Run location unknown\n\nThe execution step has not been decided.\n';
  const [, step, why] = recorded;
  if (step === 'a') return `# Runs on this computer (step a)\n\n${why}\n\nNeeds: This computer; nothing has to be installed.\n\nNext: step b when a requirement needs a durable queue.\n`;
  if (step === 'b') return `# Runs in containers on this computer (step b)\n\n${why}\n\nNeeds: A local container engine, a durable queue and persistent storage.\n\nNext: step c when the app must run while this computer is off.\n`;
  return `# Runs on a joined computer (step c)\n\n${why}\n\nNeeds: A joined computer.\n`;
}
