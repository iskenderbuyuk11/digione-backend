-- Publishing is an operator action, independent of an external review/signature.
DO $$ DECLARE constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT conname FROM pg_constraint
    WHERE conrelid='legal_document_versions'::regclass AND contype='c'
      AND pg_get_constraintdef(oid) LIKE '%reviewed_at%'
  LOOP
    EXECUTE format('ALTER TABLE legal_document_versions DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END $$;
ALTER TABLE legal_document_versions ADD CONSTRAINT legal_publication_dates
 CHECK(status<>'published' OR (effective_at IS NOT NULL AND published_at IS NOT NULL));
