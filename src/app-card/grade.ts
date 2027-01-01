// Presentation vocabulary for an app's access grade. This module does not grant access:
// callers must obtain the current grade and public eligibility from the enforcing server.
export type AppGrade = 'private' | 'link' | 'members' | 'public';

export interface GradeDisplay {
  readonly grade: AppGrade;
  readonly label: string;
  readonly icon: string;
  readonly who: string;
}

const displays: Record<AppGrade, GradeDisplay> = {
  private: { grade: 'private', label: '나만', icon: '🔒', who: '나만 열 수 있습니다' },
  link: { grade: 'link', label: '링크', icon: '🔗', who: '링크를 받은 사람이 열 수 있습니다' },
  members: { grade: 'members', label: '멤버', icon: '👥', who: '멤버가 열 수 있습니다' },
  public: { grade: 'public', label: '누구나', icon: '🌐', who: '누구나 열 수 있습니다' },
};

export function gradeDisplay(grade: AppGrade): GradeDisplay {
  return displays[grade];
}

/** Translate a recorded build answer, without treating an absent or invalid answer as fact. */
export function gradeFromAudience(answer: unknown): AppGrade | undefined {
  switch (answer) {
    case 'self': return 'private';
    case 'link': return 'link';
    case 'members': return 'members';
    case 'public': return 'public';
    default: return undefined;
  }
}

/** Public eligibility must be explicitly confirmed by both authoritative checks. */
export function publicGradeOption(plan: { allowed: boolean; reason?: string } | undefined,
  rules: { allowed: boolean; reason?: string } | undefined): { enabled: boolean; reason?: string } {
  if (!plan?.allowed) return { enabled: false, reason: plan?.reason || '요금제에서 공개 앱을 허용하는지 확인할 수 없습니다.' };
  if (!rules?.allowed) return { enabled: false, reason: rules?.reason || '공개 앱 규칙에서 허용하는지 확인할 수 없습니다.' };
  return { enabled: true };
}
