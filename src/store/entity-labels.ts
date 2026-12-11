import { db } from "../db";
import type { EntityLabel } from "../shared/types";

const upsert = db.query<void, [string, string, string]>(
  `INSERT INTO entity_labels (entity_id, test_case, updated_at) VALUES (?, ?, ?)
   ON CONFLICT(entity_id) DO UPDATE SET test_case = excluded.test_case, updated_at = excluded.updated_at`,
);
const selectOne = db.query<{ test_case: string }, [string]>("SELECT test_case FROM entity_labels WHERE entity_id = ?");
const selectAll = db.query<EntityLabel, []>("SELECT * FROM entity_labels ORDER BY updated_at DESC");
const deleteOne = db.query<void, [string]>("DELETE FROM entity_labels WHERE entity_id = ?");

export function setEntityLabel(entityId: string, testCase: string) {
  upsert.run(entityId, testCase, new Date().toISOString());
}

export function deleteEntityLabel(entityId: string) {
  deleteOne.run(entityId);
}

export function listEntityLabels(): EntityLabel[] {
  return selectAll.all();
}

/** First pinned label among the given ids, most specific first (entity, then transaction, then subscription). */
export function resolveEntityLabel(ids: (string | null)[]): string | null {
  for (const id of ids) {
    if (!id) continue;
    const row = selectOne.get(id);
    if (row) return row.test_case;
  }
  return null;
}
