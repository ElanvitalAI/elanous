// CANVAS-WF-TO-V2 (Weave name · 대표 12-11 22:5x «Weave / 위브») — the one place the workflow product's user-facing name lives.
// Screens never spell «Workflow(s)» or «워크플로» as the product name: they ask for `workflow.brand` (or a phrase that
// interpolates `{brand}`). Internal identifiers (graph · workflow modules · /workflows route · API paths · file names) keep
// their names. «Automations / 자동 실행» (scheduled runs) is a different user term and is not touched here.
// Pure table, no import: the PWA (static export), the desktop shell and the tests share it.

export type WorkflowBrandLocale = 'en' | 'ko';
export type WorkflowBrandKey = keyof typeof STRINGS.en;

const STRINGS = {
  en: {
    'workflow.brand': 'Weave',
    'workflow.list': '{brand} list',
    'workflow.publish': 'Publish {brand}',
    'workflow.unconfigured': 'No daemon connection is set. Enter the Base URL in Settings to see your {brand} list.',
    'workflow.nameField': '{brand} name (kebab-case)',
  },
  ko: {
    'workflow.brand': '위브',
    'workflow.list': '{brand} 목록',
    'workflow.publish': '{brand} 게시',
    'workflow.unconfigured': 'Daemon 연결이 설정되지 않았습니다. Settings 에서 Base URL 을 입력하면 {brand} 목록이 표시됩니다.',
    'workflow.nameField': '{brand} 이름 (kebab-case)',
  },
} as const;

/** The PWA renders with `<html lang="ko">`; screens without a locale of their own use this. */
export const WORKFLOW_BRAND_DEFAULT_LOCALE: WorkflowBrandLocale = 'ko';

/** Any other locale tag (ja · fr · ko-KR …) — exact ko/en, a `ko-`/`en-` region tag, else the English value. */
export function workflowBrandLocale(tag: string | null | undefined): WorkflowBrandLocale {
  const base = (tag ?? '').trim().toLowerCase().split(/[-_]/u)[0];
  return base === 'ko' ? 'ko' : 'en';
}

/** One user-facing string. `{brand}` is filled with `workflow.brand` of the same locale; other `{name}`s from `vars`. */
export function workflowText(
  key: WorkflowBrandKey,
  locale: string = WORKFLOW_BRAND_DEFAULT_LOCALE,
  vars: Readonly<Record<string, string | number>> = {},
): string {
  const table = STRINGS[workflowBrandLocale(locale)];
  const brand = table['workflow.brand'];
  return table[key].replace(/\{([a-zA-Z_]\w*)\}/gu, (match, name: string) =>
    name === 'brand' ? brand : Object.hasOwn(vars, name) ? String(vars[name]) : match);
}

/** The product name alone («Weave» / «위브»). */
export function workflowBrand(locale: string = WORKFLOW_BRAND_DEFAULT_LOCALE): string {
  return workflowText('workflow.brand', locale);
}

/** Every key in every locale — for tests and the desktop shell's own tables. */
export const WORKFLOW_BRAND_STRINGS: Readonly<Record<WorkflowBrandLocale, Readonly<Record<WorkflowBrandKey, string>>>> = STRINGS;
