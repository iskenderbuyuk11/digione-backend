CREATE TABLE review_likes (
  review_id text NOT NULL,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  collection text NOT NULL DEFAULT 'reviews' CHECK (collection='reviews'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (review_id,customer_id),
  FOREIGN KEY (collection,review_id) REFERENCES entities(collection,id) ON DELETE CASCADE
);
CREATE INDEX review_likes_customer ON review_likes(customer_id);
