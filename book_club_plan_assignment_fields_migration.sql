ALTER TABLE book_club_plan_assignments
    ADD COLUMN IF NOT EXISTS month_number INTEGER,
    ADD COLUMN IF NOT EXISTS reference_barcode TEXT;

UPDATE book_club_plan_assignments
   SET month_number = week_number
 WHERE month_number IS NULL
   AND week_number IS NOT NULL;
