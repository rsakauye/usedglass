# Generated history seed

These files are generated. Do not edit them by hand.

They freeze the listing-to-model mapping and the daily per-model price summaries from the
snapshots that were on the `data` branch when this seed was built. `data/state.json` drops
listings unseen for 120 days, and the daily snapshots store listing IDs and prices only, so
this seed has to live on `main` even if later pull requests change paused-dealer handling.

- `model-history-backfill.json`: one row per model per snapshot day. Each row is
  `[median, min, max, p25, p75, listing_count, dealer_count]`.
- `listing-model-map.json`: listing id to model key for snapshot listings that had a model key
  in `state.json` at backfill time.

The daily job (`scraper/run.py`) merges both files into `data/model-history.json` and
`data/listing-model-map.json`. A date already stored in the permanent history is left unchanged.
Paused dealers are excluded from new daily summaries going forward. The backfill keeps dealers
that were present in the historical snapshots.

Rebuild:

```
python -m scraper.modelhistory backfill --data /path/to/data-branch-checkout --out-dir data-seed
```
