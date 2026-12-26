ALTER TABLE assets ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'VND';

CREATE OR REPLACE VIEW asset_rows AS
SELECT a.id, a.tag, a.type_id, t.name AS type, a.model, a.serial, a.status, a.holder_id,
       h.name AS holder, h.department, a.location_id, l.name AS location, a.purchased_on,
       a.price, a.supplier, a.warranty_until, a.note, a.version, a.created_at, a.updated_at,
       a.currency
FROM assets a
JOIN catalog t ON t.id = a.type_id
LEFT JOIN contacts h ON h.id = a.holder_id
LEFT JOIN catalog l ON l.id = a.location_id;
