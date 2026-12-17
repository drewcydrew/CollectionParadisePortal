# Targets charts API: update a metric value

`PUT /api/targets-charts/metric-value` updates one library collection's healthy-item metric value and, optionally, its target threshold.

This endpoint does not require authentication. Anyone able to reach it can change the underlying collection metric values and target thresholds.

```http
PUT /api/targets-charts/metric-value
Content-Type: application/json

{
  "libraryCode": "Branch Library",
  "collectionCode": "Adult Fiction",
  "metric": "dead",
  "value": 12,
  "thresholdValue": 25
}
```

The successful response is:

```json
{
  "libraryCode": "Branch Library",
  "collectionCode": "Adult Fiction",
  "metric": "dead",
  "value": 12,
  "thresholdValue": 25
}
```

- `metric` must be exactly `grubby`, `dead`, `doa`, or `age`.
- `value` must be a JSON number that is a non-negative integer no greater than 2,147,483,647. Grubby uses minimum charges; the other metrics use periods of 30-day months.
- Optional `thresholdValue` is the target threshold returned by charts as `thresholdValue`. It must be a JSON number that is a signed 32-bit integer from -2,147,483,648 to 2,147,483,647; it is not restricted to 0–100.
- Library and collection must be nonempty strings of at most 100 characters and exactly match a pair in chart inventory. Invalid input returns `400`; an unknown pair returns `404`.
- Both supplied values are saved atomically. If `thresholdValue` is omitted, existing thresholds remain unchanged and new settings use a threshold of 0; the response omits `thresholdValue` as before. Existing case variants of a metric name are updated together.
- The new value affects the individual metric charts, the `healthyitems` chart, and healthy-item results classification. Database errors return `500`.

## Healthy-items status defaults

With no `status` filter, the `healthyitems` chart and `/api/results-by-target` include `LOST-ASSUM` items, but exclude `MISSING`, `LOST-CLAIM`, `AVAIL_SOON`, and null statuses. Other chart types still exclude `LOST-ASSUM` by default. Explicit status filters are unchanged: for example, `status=lost` selects `LOST-ASSUM`, while `status=available` excludes it. Barcode results retain the existing 5,000-result limit and exclusive reason classification.

## BISAC and DEI filters

`/api/targets-charts` (every `chartType`), `/api/results-by-target` and `/api/statistics-by-target` accept optional `bisac` and `dei` parameters. Matching works as on the Cultivate routes (`resultsaggregated`, `allstatistics`):

- `bisac`: one value is a case-insensitive partial match on `bisac`. Several comma-separated values must match exactly.
- `dei`: an item matches when `dei_books` has a row for its barcode. One value is a case-insensitive partial match on `dei_category`. Several values must match exactly.
- When both are given, an item must match both.
- A repeated parameter (for example `bisac=A&bisac=B`) returns `400`. Send one comma-separated value instead.

Target crops store `bisac` and `dei` in `cultivation.targetQuery`, so refreshing a crop applies the same filters again.

## Inclusive healthy-items summary

For `GET /api/targets-charts?chartType=healthyitems`, each collection's `doaItems`, `deadItems`, `grubbyItems`, `ageItems`, and nested `matchingItems` count every barcode matching that metric. A barcode can contribute to multiple metrics. `invalidItems` counts each unhealthy barcode once, so it can be less than the sum of those metric counts.

Each collection also has `metricCombinations`: counts of barcodes matching **exactly** each nonempty combination of `doa`, `dead`, `grubby`, and `age`. For example:

```json
{
  "invalidItems": 6,
  "deadItems": 5,
  "grubbyItems": 3,
  "metricCombinations": [
    { "metrics": ["dead"], "count": 3 },
    { "metrics": ["dead", "grubby"], "count": 2 },
    { "metrics": ["grubby"], "count": 1 }
  ]
}
```

To find a union, sum the counts of combinations containing at least one selected metric. Here the Dead-or-Grubby union is 6, not 8. `metricCombinations` is empty when no items match; its counts sum to `invalidItems`. Unions deduplicate within each library–collection group only, not across groups.

`results-by-target` and `statistics-by-target` still use exclusive DOA → Dead → Grubby → Age selection. Their metric-specific counts or drilldowns can therefore be smaller than the inclusive summary.

## Health reasons for target results

`GET /api/results-by-target` also returns an `items` array alongside its existing barcode fields:

```json
{
  "metricType": "Grubby",
  "barcodes": ["A-100"],
  "items": [{ "barcode": "A-100", "metrics": ["grubby", "age"] }],
  "totalItems": 1,
  "isLimited": false,
  "limitMessage": null
}
```

There is exactly one item for each returned barcode, in the same order; `items` is `[]` for no results and shares the 5,000-result limit. Each nonempty `metrics` array uses `doa`, `dead`, `grubby`, and `age` for all matching conditions, including metrics not requested in `metricType`. Duplicate barcode records contribute matches from all library/collection groups passing the request filters.

The request's `metricType` still selects barcodes using exclusive DOA → Dead → Grubby → Age classification per library/collection/barcode. Consequently, a client's priority applied to `metrics` can differ from the classification that selected a barcode. As in the existing classification, a missing threshold does not restrict that metric, even when a corresponding date is missing; other conditions, such as DOA's charge limit, still apply.

## Comparing with Express allstatistics

The Express `/api/allstatistics`, `/api/results-lite`, and `/api/count` routes exclude `AVAIL_SOON` items from results and excluded-library presence checks. Requests explicitly specifying `status=avail-soon` return `400`; items with a null status remain included when no status filter is supplied. The separate Vercel allstatistics and count handlers do not have this exclusion.

## Statistics by target

`GET /api/statistics-by-target?metricType=DOA,Grubby&libraryCode=Branch%20Library&collectionGroup=Adult` returns the allstatistics count, min/max fields, six distributions, and criteria for the selected health reasons. It does not require authentication. Its criteria also identify `metricType` and, when supplied, `collectionGroup`.

- `metricType` is required and accepts case-insensitive, comma-separated `DOA`, `Dead`, `Grubby`, and `Age`. Reasons are exclusive in that order. The optional `libraryCode`, `collectionCode`, `collectionGroup`, `status`, `bisac`, and `dei` filters behave as in `/api/results-by-target`; other query parameters return `400`.
- As in `/api/results-by-target`, collection codes and resolved group members are combined. If a group resolves to no collections and no `collectionCode` is supplied, no collection restriction is applied.
- Selection uses the same thresholds and status defaults as `/api/results-by-target`, and does not apply allstatistics' creation-date cutoff. `AVAIL_SOON` and null statuses are excluded, and `LOST-ASSUM` is included by default.
- Statistics count all matching distinct non-null barcodes, not just the first 5,000 returned by `/api/results-by-target`. For duplicate barcodes, the endpoint uses one matching record, ordered by library, collection, creation date, last activity, then charges (nulls last).
- Distribution calculations retain allstatistics' handling of missing and future values; distribution frequencies can therefore differ from `count`. The DOA distributions include selected records with fewer than two charges, regardless of which reason selected them.
- This endpoint is available on the Express server; it is not implemented by the separate Vercel handlers.
