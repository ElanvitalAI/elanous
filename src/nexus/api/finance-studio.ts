import { checkAuth, type MetaAuthOpts } from './meta-auth.js';
import { gatherFinancePage, parseFinanceConditions, type FinanceProvider } from '../../domains/finance-studio.js';

export async function handleFinanceStudio(req: Request, auth: MetaAuthOpts, provider?: FinanceProvider, now?: () => Date): Promise<Response> {
  if (!checkAuth(req, auth)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  let conditions;
  try { conditions = parseFinanceConditions(await req.json()); }
  catch { return Response.json({ error: 'Invalid screening conditions' }, { status: 400 }); }
  try { return Response.json(await gatherFinancePage(conditions, provider, now)); }
  catch { return Response.json({ error: 'Screening data is unavailable. Check your market data connection and try again.' }, { status: 503 }); }
}
