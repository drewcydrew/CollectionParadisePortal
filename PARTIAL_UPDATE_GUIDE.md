# Partial Crop Updates Guide - Safe Item-Level Syncing

**Last Updated:** February 17, 2026

---

## ✅ Verified: Partial Updates Are Safe

Both cropdata endpoints support partial updates **without** deleting items not in your payload. Missing books are **preserved**, not marked as deleted.

---

## Endpoint Comparison: Orphan Deletion Behavior

| Endpoint                                    | Deletes Orphans? | Use Case                                          |
| ------------------------------------------- | ---------------- | ------------------------------------------------- |
| **POST /api/cropdata**                      | ❌ **NO**        | Partial item updates - safe for incremental syncs |
| **POST /api/cropdata/delta**                | ❌ **NO**        | Delta sync with conflict detection - recommended  |
| **POST /api/crops (sync_mode: delta)**      | ❌ **NO**        | Crop + items sync preserving orphans              |
| **POST /api/crops (sync_mode: full)**       | ✅ **YES**       | Full sync treating payload as complete truth      |
| **POST /api/crops (default, no sync_mode)** | ✅ **YES**       | Backward compatible full sync                     |

---

## Recommended: Use POST /api/cropdata/delta

For partial updates, use the **delta endpoint** for better safety and features:

### Advantages

✅ Explicit delta mode - never deletes orphans  
✅ Clock skew detection (prevents future timestamps)  
✅ Detailed conflict reporting (shows when server has newer data)  
✅ Batch size validation (prevents overflow)  
✅ Old data warnings (flags stale timestamps)  
✅ Strategic merge (server-wins on conflicts)

### Example: Update 3 Books in a Crop

```javascript
const changedItems = [
  {
    crop_id: "fiction2024",
    item_barcode: "12345",
    title: "Updated Book Title",
    author: "Updated Author",
    last_edited: new Date().toISOString(),
    deleted: false,
  },
  {
    crop_id: "fiction2024",
    item_barcode: "67890",
    title: "Another Updated Book",
    last_edited: new Date().toISOString(),
    deleted: false,
  },
  {
    crop_id: "fiction2024",
    item_barcode: "11111",
    title: "New Book",
    last_edited: new Date().toISOString(),
    deleted: false,
  },
];

const response = await fetch("/api/cropdata/delta", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(changedItems),
});

const result = await response.json();
```

**Response:**

```json
{
  "success": true,
  "delta_mode": true,
  "message": "Delta sync completed: 1 inserted, 2 updated, 0 skipped",
  "total": 3,
  "inserted": 1,
  "updated": 2,
  "skipped": 0,
  "conflicts": 0,
  "data": [
    /* updated items */
  ]
}
```

**Result:** Only these 3 items are affected. All other items in the crop remain unchanged.

---

## Alternative: Use POST /api/cropdata

The standard cropdata endpoint also supports partial updates:

### Example: Batch Update

```javascript
const updates = [
  {
    crop_id: "fiction2024",
    item_barcode: "12345",
    title: "New Title",
    last_edited: new Date().toISOString(),
  },
  {
    crop_id: "fiction2024",
    item_barcode: "67890",
    notes: "Added notes",
    last_edited: new Date().toISOString(),
  },
];

const response = await fetch("/api/cropdata", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(updates),
});
```

**Difference from /delta:**

- ✅ Still no orphan deletion
- ❌ No clock skew detection
- ❌ No detailed conflict reporting
- ❌ No batch size validation

**Recommendation:** Use `/delta` for production apps.

---

## How to Explicitly Delete Items

To delete an item, **explicitly mark it as deleted** in your payload:

```javascript
const deletions = [
  {
    crop_id: "fiction2024",
    item_barcode: "99999",
    deleted: true, // ← Explicit deletion flag
    last_edited: new Date().toISOString(),
  },
];

await fetch("/api/cropdata/delta", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(deletions),
});
```

**Result:** Item 99999 is soft-deleted (tombstoned). All other items remain active.

---

## When Orphan Deletion DOES Happen

Orphan deletion **only occurs** with `POST /api/crops` when sending items array:

### Full Sync Mode (deletes orphans)

```javascript
await fetch("/api/crops", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    crop_id: "fiction2024",
    name: "Fiction Collection",
    sync_mode: "full", // ← Explicit full sync
    items: [
      { item_barcode: "12345", title: "Book 1" },
      { item_barcode: "67890", title: "Book 2" },
    ],
  }),
});
```

**Result:** Items 12345 and 67890 are upserted. **All other items in this crop are marked deleted.**

### Delta Sync Mode (preserves orphans)

```javascript
await fetch("/api/crops", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    crop_id: "fiction2024",
    name: "Fiction Collection",
    sync_mode: "delta", // ← Explicit delta sync
    items: [{ item_barcode: "12345", title: "Updated Book 1" }],
  }),
});
```

**Result:** Only item 12345 is updated. All other items remain unchanged.

---

## Safety Best Practices

### ✅ DO: Partial Updates with Delta Endpoint

```javascript
// Safe: Only update changed items
const changedItems = localItems.filter((item) => item.isModified);
await fetch("/api/cropdata/delta", {
  method: "POST",
  body: JSON.stringify(changedItems),
});
```

### ✅ DO: Explicit Deletions

```javascript
// Safe: Explicitly mark deletions
const itemsToDelete = localDeletedItems.map((item) => ({
  ...item,
  deleted: true,
  last_edited: new Date().toISOString(),
}));
await uploadDelta([...updatedItems, ...itemsToDelete]);
```

### ✅ DO: Batch with Size Limits

```javascript
// Safe: Respect batch size limits
const BATCH_SIZE = 2000;
for (let i = 0; i < items.length; i += BATCH_SIZE) {
  const batch = items.slice(i, i + BATCH_SIZE);
  await fetch("/api/cropdata/delta", {
    method: "POST",
    body: JSON.stringify(batch),
  });
}
```

### ❌ DON'T: Use Full Sync for Partial Updates

```javascript
// DANGEROUS: This will delete missing items!
await fetch("/api/crops", {
  method: "POST",
  body: JSON.stringify({
    crop_id: "fiction2024",
    sync_mode: "full", // ⚠️ Will delete orphans
    items: partialItemList, // Missing items will be deleted!
  }),
});
```

### ❌ DON'T: Assume Orphan Deletion

```javascript
// WRONG ASSUMPTION: Missing items are NOT automatically deleted
const onlyChangedItems = [item1, item2];
await fetch("/api/cropdata/delta", {
  method: "POST",
  body: JSON.stringify(onlyChangedItems),
});
// ⚠️ Other items are preserved, not deleted
```

---

## Common Use Cases

### Use Case 1: User Edits a Single Book

```javascript
// Update just the one edited item
const updatedItem = {
  crop_id: currentCropId,
  item_barcode: editedBook.barcode,
  title: editedBook.newTitle,
  notes: editedBook.newNotes,
  last_edited: new Date().toISOString(),
};

await fetch("/api/cropdata/delta", {
  method: "POST",
  body: JSON.stringify([updatedItem]),
});
```

**Result:** Only that book is updated. All others unchanged.

---

### Use Case 2: Sync 5 Changed Items After Offline Edits

```javascript
// Compare local vs server to find changes
const checksums = await fetch(
  `/api/cropdata/checksums?crop_id=${cropId}&includeDeleted=true`,
).then((r) => r.json());

const changedLocally = localItems.filter((local) => {
  const server = checksums.find((s) => s.item_barcode === local.barcode);
  return !server || new Date(local.lastEdited) > new Date(server.last_edited);
});

// Upload only changed items
if (changedLocally.length > 0) {
  await fetch("/api/cropdata/delta", {
    method: "POST",
    body: JSON.stringify(changedLocally),
  });
}
```

**Result:** Only changed items are synced. Unchanged items skipped.

---

### Use Case 3: Delete 3 Books and Update 2 Others

```javascript
const payload = [
  // Deletions
  {
    crop_id: cropId,
    item_barcode: "11111",
    deleted: true,
    last_edited: new Date().toISOString(),
  },
  {
    crop_id: cropId,
    item_barcode: "22222",
    deleted: true,
    last_edited: new Date().toISOString(),
  },
  {
    crop_id: cropId,
    item_barcode: "33333",
    deleted: true,
    last_edited: new Date().toISOString(),
  },
  // Updates
  {
    crop_id: cropId,
    item_barcode: "44444",
    title: "Updated Title",
    last_edited: new Date().toISOString(),
  },
  {
    crop_id: cropId,
    item_barcode: "55555",
    notes: "Added notes",
    last_edited: new Date().toISOString(),
  },
];

await fetch("/api/cropdata/delta", {
  method: "POST",
  body: JSON.stringify(payload),
});
```

**Result:** 3 items deleted, 2 updated. All other items preserved.

---

### Use Case 4: Initial Full Sync (New Device Setup)

```javascript
// For initial sync, use full mode to ensure complete dataset
const allLocalItems = await getAllLocalItems(cropId);

await fetch("/api/crops", {
  method: "POST",
  body: JSON.stringify({
    crop_id: cropId,
    name: cropName,
    sync_mode: "full", // Appropriate for initial sync
    items: allLocalItems,
  }),
});
```

**Result:** Complete crop state synced. Server matches local exactly.

---

## Conflict Handling

The delta endpoint detects conflicts and reports them:

### Example Conflict Response

```json
{
  "success": true,
  "delta_mode": true,
  "conflicts": 2,
  "conflict_details": [
    {
      "crop_id": "fiction2024",
      "item_barcode": "12345",
      "server_last_edited": "2026-02-17T15:00:00Z",
      "client_last_edited": "2026-02-17T14:00:00Z",
      "resolution": "kept_server_version"
    },
    {
      "crop_id": "fiction2024",
      "item_barcode": "67890",
      "server_last_edited": "2026-02-17T16:00:00Z",
      "client_last_edited": "2026-02-17T14:30:00Z",
      "resolution": "kept_server_version"
    }
  ]
}
```

### How to Handle Conflicts

```javascript
const result = await uploadDelta(changedItems);

if (result.conflicts > 0) {
  // Server had newer data - fetch it
  const serverVersions = await Promise.all(
    result.conflict_details.map((conflict) =>
      fetchItem(conflict.crop_id, conflict.item_barcode),
    ),
  );

  // Merge or prompt user
  await mergeConflictedItems(serverVersions);

  // Show notification
  showNotification(`${result.conflicts} items were updated by another device`);
}
```

---

## Summary: When to Use Each Endpoint

| Scenario                   | Recommended Endpoint                | Reason                  |
| -------------------------- | ----------------------------------- | ----------------------- |
| User edited 1-10 items     | `POST /api/cropdata/delta`          | Safest, best validation |
| Background sync of changes | `POST /api/cropdata/delta`          | Conflict detection      |
| Bulk import from file      | `POST /api/cropdata/delta`          | Batch validation        |
| Initial device setup       | `POST /api/crops (sync_mode: full)` | Complete state sync     |
| Factory reset recovery     | `POST /api/crops (sync_mode: full)` | Ensure clean slate      |
| Quick single-item update   | `POST /api/cropdata`                | Simple upsert           |
| Legacy app integration     | `POST /api/cropdata`                | Compatible              |

**Default recommendation:** Use `POST /api/cropdata/delta` for all partial updates.

---

## Error Handling

### Batch Size Exceeded

```json
{
  "success": false,
  "error": "Batch size exceeds maximum of 5000 records. Current: 6000",
  "max_batch_size": 5000
}
```

**Solution:** Split into multiple batches.

### Clock Skew Detected

```json
{
  "success": false,
  "error": "Clock skew detected: timestamps are too far in the future",
  "issues": [
    {
      "barcode": "12345",
      "issue": "future_timestamp",
      "diff_minutes": 600
    }
  ]
}
```

**Solution:** Sync device clock or remove `last_edited` (server will use current time).

### Validation Failed

```json
{
  "success": false,
  "error": "3 record(s) missing required crop_id or item_barcode field"
}
```

**Solution:** Ensure all items have `crop_id` and `item_barcode`.

---

## Quick Reference

```javascript
// ✅ SAFE PARTIAL UPDATE (Recommended)
await fetch("/api/cropdata/delta", {
  method: "POST",
  body: JSON.stringify(changedItemsArray),
});

// ✅ EXPLICIT DELETION
await fetch("/api/cropdata/delta", {
  method: "POST",
  body: JSON.stringify([
    {
      crop_id: "...",
      item_barcode: "...",
      deleted: true,
      last_edited: new Date().toISOString(),
    },
  ]),
});

// ⚠️ FULL SYNC (Deletes orphans)
await fetch("/api/crops", {
  method: "POST",
  body: JSON.stringify({
    crop_id: "...",
    sync_mode: "full",
    items: completeItemsList, // Must be complete!
  }),
});

// ✅ DELTA SYNC VIA CROPS ENDPOINT (Preserves orphans)
await fetch("/api/crops", {
  method: "POST",
  body: JSON.stringify({
    crop_id: "...",
    sync_mode: "delta", // ← Key difference
    items: partialItemsList, // Can be partial
  }),
});
```

---

## Verification Test

To verify partial updates work correctly:

```javascript
// 1. Add 3 items to a crop
await uploadItems([item1, item2, item3]);

// 2. Update only 1 item
await fetch("/api/cropdata/delta", {
  method: "POST",
  body: JSON.stringify([
    {
      ...item1,
      title: "Updated Title",
    },
  ]),
});

// 3. Fetch all items
const allItems = await fetch(`/api/cropdata?crop_id=${cropId}`).then((r) =>
  r.json(),
);

// ✅ VERIFY: Should have 3 items
// - item1 with updated title
// - item2 unchanged
// - item3 unchanged
console.assert(allItems.length === 3, "All items preserved");
console.assert(
  allItems.find((i) => i.item_barcode === item1.barcode).title ===
    "Updated Title",
);
console.assert(
  allItems.find((i) => i.item_barcode === item2.barcode).title === item2.title,
);
```

---

**✅ Confirmed:** Partial updates are safe with `/api/cropdata` and `/api/cropdata/delta` endpoints!
