-- Existing checkouts have already reserved or deducted their inventory.
ALTER TABLE orders ADD COLUMN stock_allocated boolean NOT NULL DEFAULT true;
