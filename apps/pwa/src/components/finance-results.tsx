import type { FinanceNumber, FinancePage, FinanceSection } from '../../../../src/domains/finance-page-types';

// Its own file: a page file may export only the page (the screen build refuses any other export).
function NumberValue({ number }: { number: FinanceNumber }) {
  return <span>{number.value.toLocaleString()} <small>(Source: {number.source}; retrieved: {number.time})</small></span>;
}
function Section({ title, section }: { title: string; section: FinanceSection }) {
  return <section><h3 className="font-semibold">{title}</h3>
    {section.status === 'unavailable' ? <p>Data unavailable. Check the provider connection.</p> : section.items.length === 0 ? <p>No records returned.</p> :
      <ul className="list-disc pl-5">{section.items.map((item, i) => <li key={`${item.title}-${item.date}-${i}`}>
        {item.url ? <a className="underline" href={item.url} target="_blank" rel="noreferrer">{item.title}</a> : item.title}
        {' — '}Reported: {item.date} · Source: {item.source} · Retrieved: {item.retrievedAt}
        {item.numbers?.map(entry => <div key={entry.label}>{entry.label}: <NumberValue number={entry.number} /></div>)}
      </li>)}</ul>}
  </section>;
}
export function FinanceResults({ page }: { page: FinancePage }) {
  return <>
    {page.stocks.length === 0 && <p>No stocks matched these conditions.</p>}
    {page.stocks.map(stock => <article className="space-y-3 rounded border p-4" key={stock.symbol}>
      <h2 className="text-lg font-semibold">{stock.name} ({stock.symbol})</h2>
      <p>Screening source: {stock.source} · Retrieved: {stock.retrievedAt}</p>
      <p>Market capitalization: {stock.marketCap ? <NumberValue number={stock.marketCap} /> : 'Unavailable'}</p>
      <p>Dividend yield: {stock.dividendYield ? <NumberValue number={stock.dividendYield} /> : 'Unavailable'}</p>
      <Section title="News" section={stock.news} />
      <Section title="Filings" section={stock.filings} />
      <Section title="Insider transaction flows" section={stock.flows} />
    </article>)}
  </>;
}
