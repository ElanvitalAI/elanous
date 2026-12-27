# Finance paper rules

Run the `finance-paper-rule` weave with input containing a `rule` (symbol, side,
quantity, `when` as `at-or-below` or `at-or-above`, and price) and an `event`
(id, symbol, price). The result is a hypothetical order at the supplied event price,
not a fill, forecast, or broker submission. Prices, fees and market liquidity are
not independently verified. Each event ID is recorded once per workspace; a retry returns the stored decision
with `replayed: true`. Reusing an ID with different rule or event data is rejected.
The weave does not yet provide daily/loss stops; do not use it for autonomous trading.

## Try three local examples

The fictional inputs in `examples/buy-dip.json`, `examples/sell-rise.json`, and
`examples/no-match.json` run the included paper-rule weave for free, without a
broker account or API key. From the installed plugin directory, open any JSON
file in a text editor, change its rule or event, and run:

```sh
elanous graph run graph/paper-rule.yaml --input "$(cat examples/buy-dip.json)" --json
```

Use a new event `id` when changing the input: each workspace remembers the
first decision for an ID and rejects different input under that ID. The output
is hypothetical; it is not an order sent to a broker.
