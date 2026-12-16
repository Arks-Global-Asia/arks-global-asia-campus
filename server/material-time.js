// Share the same publication and class metadata between the picker and scheduler.
export const materialTimes = `
  LEFT JOIN (SELECT content_id, MAX(NULLIF(class_date,'')) AS class_date,
    MAX(reviewed_at) AS released FROM import_items WHERE status='published' GROUP BY content_id) i ON i.content_id=c.id
  LEFT JOIN (SELECT entity, MAX(created) AS released FROM audit
    WHERE action='publish:content' GROUP BY entity) publication ON publication.entity=c.id`;
export const releasedAt = "COALESCE(i.released, publication.released)";
