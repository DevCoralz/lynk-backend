-- Messages sent while the sender is blocked are stored for the sender but must not
-- be delivered or surfaced to the protected participant.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS silent BOOLEAN NOT NULL DEFAULT false;