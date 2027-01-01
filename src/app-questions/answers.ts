/** The closed vocabulary shared with the architecture rule table. */
export interface AppAnswers {
  audience?: 'self' | 'link' | 'public';
  storage?: 'none' | 'records' | 'personal' | 'sensitive';
  money?: 'no' | 'yes';
  availability?: 'while-on' | 'always';
  crowd?: 'tens' | 'thousands' | 'burst';
}
