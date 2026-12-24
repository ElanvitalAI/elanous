// Page-authored prices only. Never infer a fiat price or convert an account balance into a cost.
export interface CreditPrice { price?: string; remaining?: string; previouslyPressed: boolean }
export function creditPrice(button: string, group: string, words: readonly string[]): CreditPrice | undefined {
  if (!words.length) return undefined;
  // The page's text joins neighbours without a space («25 creditsGenerate»): take the button's own words out first.
  if (/\p{L}/u.test(button)) group = group.split(button).join('\n');
  const quoted = words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const unit = `(?:${quoted})`;
  const mentions = new RegExp(`(?:^|[^a-z])${unit}(?![a-z])`, 'i');
  const single = '[0-9]+(?:[,.][0-9]+)*';
  const amount = `${single}(?:\\s*[-–~]\\s*${single})?`;
  const prices = new RegExp(`(?:${amount}\\s*${unit}(?![a-z])|${unit}\\s*[:：]?\\s*${amount})`, 'gi');
  const buttonPrices = button.match(prices) ?? [];
  const groupPrices = group.match(prices) ?? [];
  const buttonAmount = mentions.test(group) ? button.match(new RegExp(`(?:^|[^0-9a-z])(${single})\\s*\\)?$`, 'i'))?.[1] : undefined;
  // The button naming the unit is enough. The words around it count only with an amount: «points» alone says nothing about a price.
  if (!mentions.test(button) && !groupPrices.length && !buttonAmount) return undefined;
  const balance = /(?:remaining|balance|left|잔여|잔액|남은)/i;
  const remainingLabel = new RegExp(`(?:remaining|balance|left|잔여|잔액|남은)\\s*[:：]?\\s*((?:${single}\\s*${unit}(?![a-z]))|(?:${unit}\\s*[:：]?\\s*${single})|${single})`, 'i');
  const remainingAfter = new RegExp(`(${single}(?:\\s*${unit}(?![a-z]))?)\\s*(?:left|remaining)`, 'i');
  const remaining = remainingLabel.exec(group)?.[1] ?? remainingAfter.exec(group)?.[1];
  const costGroup = group.replace(remainingLabel, '').replace(remainingAfter, '').split(/[\n·|]/).filter(line => !balance.test(line)).join(' · ');
  const around = costGroup.match(prices) ?? [];
  const number = (text: string) => (text.match(new RegExp(amount))?.[0] ?? '').replace(/[,\s]/g, '');
  // Two different amounts in one place: say that no price is shown rather than show the wrong one.
  const only = (found: readonly string[]) => new Set(found.map(number)).size === 1 ? found[0] : undefined;
  const price = buttonPrices.length ? only(buttonPrices)
    : around.length ? only(around) ?? around.find(text => buttonAmount !== undefined && number(text) === number(buttonAmount))
    : buttonAmount;
  return { price, remaining, previouslyPressed: false };
}
