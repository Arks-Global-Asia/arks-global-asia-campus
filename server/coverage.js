import { advancesCoverage, namedClassDay } from "../shared/classroom.js";
import { one, rows } from "./common.js";

// Run after the resource write in the same transaction. Check the stored day
// because a duplicate project request can leave the original row unchanged.
export function publicationCoverage(db, batchId, kind, day, contentId) {
  if (!batchId || !advancesCoverage(kind)) return [];
  return [db.prepare(`UPDATE batches SET covered=? WHERE id=? AND covered<?
    AND EXISTS (SELECT 1 FROM content WHERE id=? AND batch_id=? AND topic_order=? AND published=1)`)
    .bind(day, batchId, day, contentId, batchId, day)];
}

// Reconcile pre-existing publications once. Subsequent manual corrections
// must survive page refreshes and scheduled runs.
export async function reconcilePublishedDays(db) {
  const key = "coverage-from-published-names-v1";
  if (await one(db, "SELECT value FROM settings WHERE key=?", key)) return;
  const materials = await rows(db, `SELECT c.batch_id,c.kind,c.title,f.name AS filename,
      i.source_path FROM content c
    LEFT JOIN files f ON f.id=c.file_id
    LEFT JOIN import_items i ON i.content_id=c.id AND i.status='published'
    WHERE c.published=1 AND c.batch_id IS NOT NULL`);
  const highest = new Map();
  for (const item of materials) {
    if (!advancesCoverage(item.kind)) continue;
    const day = namedClassDay(item.title, item.filename, item.source_path);
    if (day > (highest.get(item.batch_id) || 0)) highest.set(item.batch_id, day);
  }
  await db.batch([
    ...Array.from(highest, ([batch, day]) =>
      db.prepare("UPDATE batches SET covered=? WHERE id=? AND covered<?").bind(day, batch, day)),
    db.prepare("INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO NOTHING").bind(key, "done"),
  ]);
}
