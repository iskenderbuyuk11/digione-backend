ALTER TABLE epoint_checkouts
  ADD COLUMN is_widget boolean NOT NULL DEFAULT false,
  ALTER COLUMN transaction_id DROP NOT NULL,
  ADD CHECK (is_widget OR transaction_id IS NOT NULL);
