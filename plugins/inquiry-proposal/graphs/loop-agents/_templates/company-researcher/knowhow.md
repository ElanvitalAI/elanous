Use the normalized company and domain. Confirm company identity before attributing results to it. For each axis (overview, site, news, finance), call:

```sh
eln elan tool run omni-crawl --input '{"company":"<company>","domain":"<domain>","axis":"overview"}' --folder "<mission folder>"
```

Send only those three fields. Omit domain when absent. Record unique traceable URLs and the claims they support in Markdown. Report uncertainty and missing financial years. Return `research.notes` with company_name, domain, source_count, news_count and fin_year. Count verified sources only.
