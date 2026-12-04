-- Dev only: creates the two roles the API expects.
--   createdb lynk
--   psql postgres://<superuser>@localhost/lynk -f scripts/local-db-setup.sql
-- These passwords are for local machines only.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lynk') THEN
    CREATE ROLE lynk LOGIN PASSWORD 'lynk_dev_password';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lynk_app') THEN
    CREATE ROLE lynk_app LOGIN PASSWORD 'lynk_app_dev_password';
  ELSE
    ALTER ROLE lynk_app LOGIN PASSWORD 'lynk_app_dev_password';
  END IF;
END;
$$;

GRANT CREATE, USAGE ON SCHEMA public TO lynk;
GRANT USAGE ON SCHEMA public TO lynk_app;
GRANT CONNECT ON DATABASE lynk TO lynk_app;
