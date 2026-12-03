ALTER TABLE auth_tickets DROP CONSTRAINT IF EXISTS auth_tickets_purpose_check;
ALTER TABLE auth_tickets ADD CONSTRAINT auth_tickets_purpose_check
  CHECK (purpose IN ('login', 'signup', 'reset'));