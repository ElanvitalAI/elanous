import { renderToStaticMarkup } from 'react-dom/server';
import { LiveMoney } from './LiveMoney';

export function renderLiveMoney(money: { seconds: number; usd: number; today: number; limit: number }): string {
  return renderToStaticMarkup(<LiveMoney money={money} />);
}
