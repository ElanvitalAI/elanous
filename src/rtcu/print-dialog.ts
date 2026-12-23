/** A fresh accessibility observation, not a grant to control the screen. */
export interface PrintDialogObservation {
  readonly window: string;
  readonly buttons: readonly { readonly label: string; readonly enabled: boolean; readonly x: number; readonly y: number }[];
  readonly approved: boolean;
}
export interface PrintDialogPlan {
  readonly mode: 'dry-run' | 'approved';
  readonly action: { readonly kind: 'click'; readonly x: number; readonly y: number } | null;
  readonly reason: string;
}
export type PrintDialogDecision = { readonly allowed: true; readonly action: NonNullable<PrintDialogPlan['action']> } | { readonly allowed: false; readonly reason: string };

/** Only the unambiguous English Print dialog with one enabled Print button is recognized. */
export function planPrintDialog(observation: PrintDialogObservation): PrintDialogPlan {
  const buttons = Array.isArray(observation?.buttons) ? observation.buttons.filter(b => b?.label === 'Print') : [];
  const button = buttons[0];
  if (observation?.window !== 'Print' || buttons.length !== 1 || button.enabled !== true ||
      !Number.isSafeInteger(button.x) || !Number.isSafeInteger(button.y) || button.x < 0 || button.y < 0) {
    return { mode: 'dry-run', action: null, reason: 'Print dialog not recognized.' };
  }
  if (observation.approved !== true) return { mode: 'dry-run', action: null, reason: 'Print action needs approval.' };
  return { mode: 'approved', action: { kind: 'click', x: button.x, y: button.y }, reason: 'Print action approved.' };
}

/** This decision is not a substitute for the supervisor, screen consent, or remote-support consent. */
export function validatePrintTarget(plan: PrintDialogPlan): PrintDialogDecision {
  const action = plan?.action;
  return plan?.mode === 'approved' && action?.kind === 'click' && Number.isSafeInteger(action.x) &&
    Number.isSafeInteger(action.y) && action.x >= 0 && action.y >= 0
    ? { allowed: true, action } : { allowed: false, reason: 'No approved print action.' };
}
