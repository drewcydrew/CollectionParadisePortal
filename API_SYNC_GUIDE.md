# API Sync Guide for Crop Data

## Quick Reference: Safe Partial Updates

✅ **Both cropdata endpoints support partial updates WITHOUT deleting missing books:**

- `POST /api/cropdata` - Upserts only items in payload, preserves others
- `POST /api/cropdata/delta` - Same, but with better validation & conflict detection (recommended)

**Orphan deletion ONLY happens with `POST /api/crops` when `sync_mode: "full"`.**

📖 **See [PARTIAL_UPDATE_GUIDE.md](PARTIAL_UPDATE_GUIDE.md) for detailed instructions and examples.**

---

## Problem: Deleted Items Not Syncing Between Devices

When syncing crop data between devices, deleted items must be explicitly requested from the API. By default, the `/api/cropdata` endpoint filters out deleted records to keep the web interface clean.

## Solution: Always Include Deleted Records in Sync Requests

### Correct Sync Request

When your app syncs crop data from the server, **always** include the `includeDeleted=true` parameter:

```javascript
// ✅ CORRECT - App will receive deleted items and can remove them locally
const response = await fetch("/api/cropdata?crop_id=123&includeDeleted=true");
const data = await response.json();

// Process the data
data.forEach((item) => {
  if (item.deleted) {
    // Remove this item from local database
    localDB.delete(item.item_barcode);
  } else {
    // Update or insert this item in local database
    localDB.upsert(item);
  }
});
```

### Incorrect Sync Request

```javascript
// ❌ WRONG - App won't receive deleted items, won't know what to delete locally
const response = await fetch("/api/cropdata?crop_id=123");
const data = await response.json();
// Deleted items are excluded, so local database keeps stale records
```

## API Endpoints for Syncing

### Get Crop Data (with deleted records)

**Endpoint:** `GET /api/cropdata?crop_id={crop_id}&includeDeleted=true`

**Parameters:**

- `crop_id` (required) - Filter by specific crop ID
- `includeDeleted=true` (required for sync) - Include deleted records

**Response:**

```json
[
  {
    "crop_id": "crop123",
    "item_barcode": "12345",
    "title": "Book Title",
    "deleted": false,
    "last_edited": "2026-02-16T10:30:00Z",
    ...
  },
  {
    "crop_id": "crop123",
    "item_barcode": "67890",
    "title": "Deleted Book",
    "deleted": true,
    "last_edited": "2026-02-16T11:00:00Z",
    ...
  }
]
```

### Get All Crops (with deleted)

**Endpoint:** `GET /api/crops?garden={garden_id}&includeDeleted=true`

**Parameters:**

- `garden` (optional) - Filter by garden ID
- `includeDeleted=true` (required for sync) - Include deleted crops

### Sync Crop Data to Server

**Endpoint:** `POST /api/crops`

**Request Body:**

```json
{
  "crop_id": "crop123",
  "name": "My Crop",
  "deleted": false,
  "items": [
    {
      "item_barcode": "12345",
      "title": "Book Title",
      "deleted": false,
      "last_edited": "2026-02-16T10:30:00Z",
      ...
    }
  ]
}
```

### Health Reasons (`health_reasons`)

Books can carry an optional `health_reasons` array on `POST /api/garden-sync/:gardenId` and `POST /api/crop-sync/:cropId`.

- Allowed values: `doa`, `dead`, `grubby`, `age` (case-insensitive). Unknown values are dropped, duplicates removed, and the result is ordered DOA, Dead, Grubby, Age, capped at 4.
- A non-array value returns `400`.
- Omitted or `null`: the stored value is left unchanged.
- `[]`: clears the stored value.
- It follows the same `last_edited` winner rule as the rest of the book. It is stored as a JSON array string in `cropdata.health_reasons` (`NULL` when empty).
- GET responses (full and delta) return `health_reasons` as an array of strings, or `null` when empty.

Apply the column migration before deploying: `health_reasons_migration.sql`.

### Title Presence (`title_presence`)

Books can carry an optional `title_presence` value (any JSON object, array, or scalar) on `POST /api/garden-sync/:gardenId` (applied to each `crops[].books[]`) and `POST /api/crop-sync/:cropId` (full and delta modes).

- Omitted or `null`: the stored value is left unchanged, so older clients cannot wipe it.
- Any other value is stored as JSON in the `jsonb` column `cropdata.title_presence`. The server does not validate its shape.
- It follows the same `last_edited` winner rule as the rest of the book.
- GET responses (full and delta, both endpoints) return `title_presence` as the stored JSON value, or `null` when empty.

Apply the column migration before deploying: `title_presence_migration.sql`.

### Title Checkout History (`title_checkout_history`)

Books can carry an optional `title_checkout_history` value (any JSON object, array, or scalar) on `POST /api/garden-sync/:gardenId` (applied to each `crops[].books[]`) and `POST /api/crop-sync/:cropId`.

- Omitted or `null`: the stored value is left unchanged, so older clients cannot wipe it.
- Any other value is stored as JSON in the `jsonb` column `cropdata.title_checkout_history`. The server does not validate its shape. A value that cannot be serialized returns `400`.
- It follows the same `last_edited` winner rule as the rest of the book.
- Books skipped by the `last_edited` check still fill the stored value if it is currently `NULL`. This is a one-time backfill for devices that already hold data. It never overwrites an existing value.
- GET responses (full and delta, both endpoints) return `title_checkout_history` as the stored JSON value, or `null` when empty.
- `POST /api/crop-transfer` copies `title_presence` and `title_checkout_history` to the new crop.

Apply the column migration before deploying: `title_checkout_history_migration.sql`. Deploy order: migration, then server, then client.

### Public Data (`public_data`)

Books can carry an optional `public_data` value (any JSON object, array, or scalar) on `POST /api/garden-sync/:gardenId` (applied to each `crops[].books[]`) and `POST /api/crop-sync/:cropId`.

- Omitted or `null`: the stored value is left unchanged, so older clients cannot wipe it.
- Any other value is stored as JSON in the `jsonb` column `cropdata.public_data`. The server does not validate its shape. A value that cannot be serialized returns `400`.
- It follows the same `last_edited` winner rule as the rest of the book.
- Books skipped by the `last_edited` check still fill the stored value if it is currently `NULL`. This is a one-time backfill for devices that already hold data. It never overwrites an existing value.
- GET responses (full and delta, both endpoints) return `public_data` as the stored JSON value, or `null` when empty.
- `POST /api/crop-transfer` copies `title_presence`, `title_checkout_history` and `public_data` to the new crop.

Apply the column migration before deploying: `ALTER TABLE cropdata ADD COLUMN IF NOT EXISTS public_data JSONB NULL;`. Deploy order: migration, then server, then client.

## Sync Strategy

### Full Sync (Initial Load)

1. Fetch all crops for a garden:

   ```
   GET /api/crops?garden={garden_id}&includeDeleted=true
   ```

2. For each crop, fetch all items:

   ```
   GET /api/cropdata?crop_id={crop_id}&includeDeleted=true
   ```

3. Process all records:
   - If `deleted === true`, remove from local database
   - If `deleted === false`, upsert to local database

### Delta Sync (Incremental Update)

For better performance, track the last sync timestamp and only fetch changed records:

```javascript
const lastSync = localStorage.getItem("lastSyncTime");

// Note: This requires a backend enhancement to filter by timestamp
const response = await fetch(
  `/api/cropdata?crop_id=123&includeDeleted=true&since=${lastSync}`,
);

// Update lastSyncTime after successful sync
localStorage.setItem("lastSyncTime", new Date().toISOString());
```

## Backend Verification

The backend is already configured correctly:

✅ The `deleted` column is properly stored in the database  
✅ The `POST /api/crops` endpoint handles deleted items correctly  
✅ The `GET /api/cropdata` endpoint supports `includeDeleted` parameter

**The only requirement is that your app must include `includeDeleted=true` in GET requests.**

## Testing

To verify sync is working:

1. On Device A:
   - Delete an item from a crop
   - Sync to server (POST request sets `deleted: true`)

2. On Device B:
   - Fetch crop data with `includeDeleted=true`
   - Verify the deleted item is in the response with `deleted: true`
   - Remove it from local database

3. On Web Interface:
   - Without `includeDeleted`, deleted items shouldn't appear
   - With `includeDeleted=true` checkbox, deleted items should appear

## Common Mistakes

❌ Forgetting `includeDeleted=true` when fetching data  
❌ Not checking the `deleted` flag when processing records  
❌ Sending DELETE requests instead of POST with `deleted: true`  
❌ Not updating `last_edited` timestamp when marking items deleted

## Crop `cultivation` (refresh criteria)

Each crop can carry an opaque JSON object, `cultivation`, describing the criteria used to generate it. The server stores, returns and copies it without interpreting it. It is unrelated to the `saved_cultivations` table and the top-level `cultivations[]` in garden-sync.

- Column: `crops.cultivation JSONB NULL` (run `crops_cultivation_migration.sql` before deploying).
- Write: `POST /api/crop-sync/:crop_id` (`crop.cultivation`) and `POST /api/garden-sync/:garden_id` (`crops[].cultivation`).
  - Must be a JSON object with an object `query` property and at most 16 KB, otherwise 400. Unknown fields are kept.
  - Absent or `null` leaves the stored value untouched.
  - Only written when the crop is new, or the request's crop `edited_date` is newer than or equal to the stored one. A request with no `edited_date` does not overwrite an existing value.
- Read: returned as `crop.cultivation` (crop-sync GET), `crops[].cultivation` (garden-sync GET), and in `GET /api/crops` and `/api/crops/my-crops`. `null` when none exists.
- Copy: `POST /api/crops/copy` and `POST /api/crop-transfer` (copy) copy the value to the new crop row. Moves keep the same row.
- Book limit per request is 20000 (crop-sync `books`, garden-sync total), so a 5000-book refresh fits in one POST. Soft-deleted books (`deleted: true`) are still accepted and returned.

## Questions?

If deleted items still aren't syncing after implementing this:

1. Check network logs - verify `includeDeleted=true` is in the request URL
2. Check the API response - verify deleted items are present with `deleted: true`
3. Check your app's database logic - verify it's removing deleted items
4. Check timestamps - ensure `last_edited` is being compared correctly

---

# Delta Sync Optimization Guide

## Overview

Delta sync reduces bandwidth and improves performance by syncing only changes instead of full datasets. The API now supports efficient delta operations through new endpoints and parameters.

## When to Use Delta Sync vs Full Sync

| Scenario                            | Recommended Approach        | Reason                     |
| ----------------------------------- | --------------------------- | -------------------------- |
| Initial app install                 | **Full Sync**               | No local data exists       |
| First sync after login              | **Full Sync**               | Ensure complete dataset    |
| Regular background sync             | **Delta Sync**              | Only changed items         |
| After long offline period (>7 days) | **Full Sync**               | Safer to resync everything |
| User manually refreshes             | **Delta Sync**              | Fast feedback              |
| Sync conflict detected              | **Full Sync** for that crop | Reset to known state       |

## New Delta Sync Endpoints

### 1. Preflight Checksums (Lightweight Comparison)

**Endpoint:** `GET /api/cropdata/checksums`

**Purpose:** Get minimal metadata for client-side delta calculation without transferring full item data.

**Parameters:**

- `crop_id` (required) - Crop to check
- `includeDeleted` (optional) - Include deleted items (default: false)
- `since` (optional) - ISO timestamp, only return items edited after this date

**Response:**

```json
[
  {
    "crop_id": "crop123",
    "item_barcode": "12345",
    "last_edited": "2026-02-16T10:30:00Z",
    "deleted": false
  },
  {
    "crop_id": "crop123",
    "item_barcode": "67890",
    "last_edited": "2026-02-16T11:00:00Z",
    "deleted": true
  }
]
```

**Usage Example:**

```javascript
// Step 1: Fetch checksums
const serverChecksums = await fetch(
  `/api/cropdata/checksums?crop_id=${cropId}&includeDeleted=true`,
).then((r) => r.json());

// Step 2: Compare with local cache
const localBarcodes = await getLocalBarcodes(cropId);
const toFetch = serverChecksums.filter(
  (s) => !localBarcodes.includes(s.item_barcode),
);
const toUpload = localBarcodes.filter(
  (b) => !serverChecksums.find((s) => s.item_barcode === b),
);

// Step 3: Only fetch/upload differences
```

**Performance:** ~80% smaller payload than full GET (4 fields vs 29 fields per item)

---

### 2. Delta-Only Upload (No Orphan Deletion)

**Endpoint:** `POST /api/cropdata/delta`

**Purpose:** Upload only changed items without assuming you're sending the complete item list.

**Key Difference from Standard POST:**

- ❌ Does NOT delete orphaned items (items not in your payload)
- ✅ Only inserts/updates items you explicitly send
- ✅ To delete an item, send it with `deleted: true`

**Request Body:**

```json
[
  {
    "crop_id": "crop123",
    "item_barcode": "12345",
    "title": "Updated Book",
    "last_edited": "2026-02-16T12:00:00Z",
    "deleted": false
  },
  {
    "crop_id": "crop123",
    "item_barcode": "99999",
    "title": "New Book",
    "last_edited": "2026-02-16T12:05:00Z",
    "deleted": false
  },
  {
    "crop_id": "crop123",
    "item_barcode": "67890",
    "deleted": true,
    "last_edited": "2026-02-16T12:10:00Z"
  }
]
```

**Response:**

```json
{
  "success": true,
  "delta_mode": true,
  "message": "Delta sync completed: 1 inserted, 1 updated, 1 skipped",
  "total": 2,
  "inserted": 1,
  "updated": 1,
  "skipped": 1,
  "conflicts": 1,
  "conflict_details": [
    {
      "crop_id": "crop123",
      "item_barcode": "12345",
      "server_last_edited": "2026-02-16T13:00:00Z",
      "client_last_edited": "2026-02-16T12:00:00Z",
      "resolution": "kept_server_version"
    }
  ],
  "warnings": [],
  "data": [
    /* inserted/updated items */
  ]
}
```

**Validations:**

- ✅ Max batch size: 5000 items (`/api/cropdata`; `/api/crop-sync` accepts up to 20000 books per request)
- ✅ Clock skew detection: Rejects timestamps >5 minutes in future
- ✅ Old data warning: Flags timestamps >7 days old
- ✅ Strategic merge: Skips items where server has newer `last_edited`

---

### 3. Timestamp-Filtered GET

**Endpoint:** `GET /api/cropdata?crop_id={id}&since={timestamp}&includeDeleted=true`

**Purpose:** Fetch only items changed since a specific timestamp.

**New Parameter:**

- `since` - ISO timestamp (e.g., `2026-02-16T10:00:00Z`)

**Usage:**

```javascript
const lastSync = await getLastSyncTime(cropId);

const changedItems = await fetch(
  `/api/cropdata?crop_id=${cropId}&since=${lastSync}&includeDeleted=true`,
).then((r) => r.json());

// Process only changed items
await mergeIntoLocalDB(changedItems);

// Update sync timestamp
await saveLastSyncTime(cropId, new Date().toISOString());
```

**Performance:** Reduces payload by ~90% for incremental syncs after initial setup.

---

### 4. Metadata-Only Crop Update

**Endpoint:** `PATCH /api/crops/:crop_id`

**Purpose:** Update crop metadata (name, type, garden) without sending items array.

**Request Body:**

```json
{
  "name": "Updated Crop Name",
  "type": "fiction",
  "garden_id": "garden456"
}
```

**Supports Conditional Updates:**

```javascript
// Only update if not modified since last fetch
await fetch(`/api/crops/${cropId}`, {
  method: "PATCH",
  headers: {
    "Content-Type": "application/json",
    "If-Unmodified-Since": lastFetchedDate,
  },
  body: JSON.stringify({ name: "New Name" }),
});
```

**Responses:**

- `200 OK` - Updated successfully
- `412 Precondition Failed` - Crop was modified by another client

**Performance:** <1KB payload vs potentially megabytes if items included.

---

### 5. Sync Summary

**Endpoint:** `GET /api/crops/:crop_id/sync-summary`

**Purpose:** Get high-level sync statistics to decide between full/delta sync.

**Response:**

```json
{
  "success": true,
  "crop_id": "crop123",
  "crop_name": "My Fiction Collection",
  "crop_edited_date": "2026-02-16T10:30:00Z",
  "total_items": 1000,
  "active_items": 950,
  "deleted_items": 50,
  "oldest_item_edit": "2026-01-01T08:00:00Z",
  "newest_item_edit": "2026-02-16T10:30:00Z"
}
```

**Usage:**

```javascript
const summary = await fetchSyncSummary(cropId);
const localItemCount = await getLocalItemCount(cropId);

if (Math.abs(summary.total_items - localItemCount) > 10) {
  // Large discrepancy - do full sync
  await performFullSync(cropId);
} else {
  // Counts match - safe to do delta sync
  await performDeltaSync(cropId);
}
```

---

### 6. Full Sync with Explicit Mode

**Endpoint:** `POST /api/crops` (enhanced)

**New Parameter:** `sync_mode`

**Values:**

- `"full"` (default) - Treats items array as complete list, deletes orphans
- `"delta"` - Only updates items in payload, preserves orphans

**Full Mode Example:**

```json
{
  "crop_id": "crop123",
  "name": "My Crop",
  "sync_mode": "full",
  "items": [
    { "item_barcode": "12345", "title": "Book 1" },
    { "item_barcode": "67890", "title": "Book 2" }
  ]
}
```

→ Any items NOT in this list will be soft-deleted (orphan cleanup)

**Delta Mode Example:**

```json
{
  "crop_id": "crop123",
  "name": "My Crop",
  "sync_mode": "delta",
  "items": [{ "item_barcode": "12345", "title": "Updated Book 1" }]
}
```

→ Only updates book 12345, leaves all other items untouched

---

## Recommended Delta Sync Flow

### Client-Side Implementation

```javascript
async function performDeltaSync(cropId) {
  try {
    // 1. Get last sync timestamp
    const lastSync = await getLastSyncTime(cropId);

    // 2. Fetch lightweight checksums for comparison
    const serverChecksums = await fetch(
      `/api/cropdata/checksums?crop_id=${cropId}&includeDeleted=true&since=${lastSync}`,
    ).then((r) => r.json());

    // 3. Compare with local data
    const localItems = await getLocalItems(cropId);
    const localChecksums = localItems.map((item) => ({
      item_barcode: item.barcode,
      last_edited: item.lastEdited,
    }));

    // 4. Identify changes
    const toUpload = [];
    const toFetch = [];

    // Find items to upload (newer locally than on server)
    for (const local of localItems) {
      const server = serverChecksums.find(
        (s) => s.item_barcode === local.barcode,
      );
      if (
        !server ||
        new Date(local.lastEdited) > new Date(server.last_edited)
      ) {
        toUpload.push(local);
      }
    }

    // Find items to fetch (newer on server or missing locally)
    for (const server of serverChecksums) {
      const local = localItems.find((l) => l.barcode === server.item_barcode);
      if (!local || new Date(server.last_edited) > new Date(local.lastEdited)) {
        toFetch.push(server.item_barcode);
      }
    }

    // 5. Upload changes (if any)
    if (toUpload.length > 0) {
      // Batch in chunks of 2000
      for (let i = 0; i < toUpload.length; i += 2000) {
        const batch = toUpload.slice(i, i + 2000);
        const result = await fetch("/api/cropdata/delta", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(batch),
        }).then((r) => r.json());

        console.log(
          `Uploaded ${result.inserted + result.updated} items, ${result.skipped} skipped`,
        );

        // Handle conflicts
        if (result.conflicts > 0) {
          await handleConflicts(result.conflict_details);
        }
      }
    }

    // 6. Fetch changes (if any)
    if (toFetch.length > 0) {
      // Fetch full data only for changed items
      const changed = await fetch(
        `/api/cropdata?crop_id=${cropId}&includeDeleted=true&since=${lastSync}`,
      ).then((r) => r.json());

      await mergeIntoLocalDB(changed);
    }

    // 7. Update last sync timestamp
    await saveLastSyncTime(cropId, new Date().toISOString());

    return {
      success: true,
      uploaded: toUpload.length,
      fetched: toFetch.length,
    };
  } catch (error) {
    console.error("Delta sync failed:", error);
    // Fallback to full sync on error
    return await performFullSync(cropId);
  }
}
```

---

## Error Handling

### Clock Skew Detection

If client timestamps are >5 minutes in the future:

**Response: 400 Bad Request**

```json
{
  "success": false,
  "error": "Clock skew detected: timestamps are too far in the future",
  "issues": [
    {
      "barcode": "12345",
      "issue": "future_timestamp",
      "client_time": "2026-02-16T20:00:00Z",
      "server_time": "2026-02-16T10:00:00Z",
      "diff_minutes": 600
    }
  ],
  "hint": "Check device clock settings"
}
```

**Client Action:** Sync device clock and retry.

---

### Batch Size Exceeded

If request contains >5000 items:

**Response: 400 Bad Request**

```json
{
  "success": false,
  "error": "Batch size exceeds maximum of 5000 records. Current: 6000",
  "max_batch_size": 5000
}
```

**Client Action:** Split into multiple requests.

```javascript
const BATCH_SIZE = 2000;
for (let i = 0; i < items.length; i += BATCH_SIZE) {
  const batch = items.slice(i, i + BATCH_SIZE);
  await uploadBatch(batch);
}
```

---

### Conditional Update Failed

If `If-Unmodified-Since` check fails:

**Response: 412 Precondition Failed**

```json
{
  "success": false,
  "error": "Precondition Failed: Crop was modified since specified date",
  "server_edited_date": "2026-02-16T12:00:00Z",
  "client_expected_date": "2026-02-16T10:00:00Z",
  "hint": "Fetch latest crop data and retry"
}
```

**Client Action:** Fetch latest data, merge changes, retry with new timestamp.

```javascript
try {
  await updateCropMetadata(cropId, { name: "New Name" }, lastFetchTime);
} catch (error) {
  if (error.status === 412) {
    // Conflict - fetch latest and resolve
    const latest = await fetchCrop(cropId);
    const resolved = await showConflictResolutionUI(local, latest);
    await updateCropMetadata(cropId, resolved, latest.edited_date);
  }
}
```

---

## Performance Comparison

| Operation                  | Full Sync | Delta Sync | Savings                   |
| -------------------------- | --------- | ---------- | ------------------------- |
| Initial setup (1000 items) | ~500 KB   | ~500 KB    | 0% (both needed)          |
| Update 5 items             | ~500 KB   | ~5 KB      | **99%**                   |
| Check for changes          | ~500 KB   | ~20 KB     | **96%** (checksums only)  |
| Metadata-only update       | ~500 KB   | <1 KB      | **99.8%** (PATCH)         |
| Fetch after 1-day offline  | ~500 KB   | ~10 KB     | **98%** (since timestamp) |

**Network Reduction:** For typical daily syncs, delta mode uses **~95% less bandwidth**.

---

## Database Performance

### Required Indexes

Run these indexes on your PostgreSQL database:

```sql
-- Optimize timestamp queries
CREATE INDEX IF NOT EXISTS idx_cropdata_last_edited
ON cropdata(last_edited);

-- Optimize filtered queries
CREATE INDEX IF NOT EXISTS idx_cropdata_crop_deleted
ON cropdata(crop_id, deleted);

-- Optimize crop timestamp queries
CREATE INDEX IF NOT EXISTS idx_crops_edited
ON crops(edited_date);
```

See `database_indexes.sql` for full details.

### Expected Performance Improvements

- ORDER BY last_edited queries: **50-80% faster**
- Filtered queries (crop_id + deleted): **40-60% faster**
- Timestamp range queries (since parameter): **70-90% faster**

---

## Migration Guide

### Step 1: Deploy Server Changes

1. Run database indexes: `database_indexes.sql`
2. Deploy updated server code
3. Verify new endpoints are available

**Test:**

```bash
curl "https://yourapi.com/api/cropdata/checksums?crop_id=test123"
```

### Step 2: Update Client (Backward Compatible)

Old clients continue to work with full sync. New clients can gradually adopt delta sync.

**Phase A: Add checksum preflight (low risk)**

```javascript
// Before full fetch, check what changed
const checksums = await fetchChecksums(cropId);
// Still do full fetch, but log comparison for monitoring
const fullData = await fetchFullData(cropId);
logDeltaMetrics(checksums, fullData);
```

**Phase B: Switch to delta uploads (medium risk)**

```javascript
// Upload only changed items
await uploadDelta(changedItems); // Uses POST /api/cropdata/delta
```

**Phase C: Switch to delta downloads (medium risk)**

```javascript
// Fetch only since last sync
const changed = await fetchSince(cropId, lastSyncTime);
```

**Phase D: Optimize metadata updates (low risk)**

```javascript
// Use PATCH for crop name/type changes
await patchCropMetadata(cropId, { name: newName });
```

### Step 3: Monitor and Optimize

Track these metrics:

- Average sync payload size (should decrease ~95%)
- Sync duration (should decrease ~80%)
- Conflict rate (should be <1%)
- 412 Precondition Failed rate (indicates concurrent edits)

---

## Troubleshooting

### Issue: Items not syncing

**Check:**

1. Is `includeDeleted=true` set?
2. Is `since` timestamp correct?
3. Are conflicts being handled?

**Debug:**

```javascript
const summary = await fetch(`/api/crops/${cropId}/sync-summary`).then((r) =>
  r.json(),
);
console.log("Server has", summary.total_items, "items");
console.log("Local has", await getLocalCount(cropId), "items");
```

### Issue: High conflict rate

**Causes:**

- Multiple devices editing simultaneously
- Clock skew between devices
- Incorrect `last_edited` timestamps

**Solutions:**

- Use `If-Unmodified-Since` for conflict detection
- Sync more frequently (reduce overlap)
- Fix device clocks

### Issue: Delta sync slower than full sync

**Causes:**

- Small datasets (<100 items) where preflight overhead exceeds savings
- Missing database indexes

**Solutions:**

- Use full sync for small crops
- Verify indexes are created: `SELECT indexname FROM pg_indexes WHERE tablename = 'cropdata';`

---

## Best Practices

1. **Use delta sync for regular background syncs** (every 15-60 minutes)
2. **Use full sync for initial setup** and after long offline periods
3. **Always set `includeDeleted=true`** in sync operations
4. **Batch uploads in chunks of 1000-2000** items
5. **Handle 412 conflicts gracefully** with user-friendly merge UI
6. **Track last sync timestamp per crop** for efficient incremental syncs
7. **Use sync summary endpoint** to validate consistency before complex operations
8. **Log and monitor conflict rates** to detect data integrity issues early

---

## Legacy Compatibility

All old endpoints still work:

- ✅ `POST /api/crops` without `sync_mode` defaults to `"full"` (current behavior)
- ✅ `GET /api/cropdata` without `since` returns all items (current behavior)
- ✅ `POST /api/cropdata` batch upload still works with strategic merge

**No breaking changes.** New features are additive.
