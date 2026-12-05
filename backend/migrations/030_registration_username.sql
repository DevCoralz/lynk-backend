-- Registration: the username is chosen after the code is verified.
-- Names keep the case the person typed; uniqueness is still case-insensitive
-- through idx_users_username_lower.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_username_shape;
ALTER TABLE users ADD CONSTRAINT users_username_shape CHECK (
  username IS NULL
  OR (
    char_length(username) BETWEEN 3 AND 30
    AND username ~ '^[A-Za-z0-9]([A-Za-z0-9._]*[A-Za-z0-9])?$'
  )
);
