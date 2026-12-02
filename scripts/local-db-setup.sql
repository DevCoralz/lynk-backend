-- Dev only. Run once as a superuser against the lynk database:
--   createdb lynk
--   psql postgres://<superuser>@localhost/lynk -f scripts/local-db-setup.sql
--
-- Creates the two roles the API expects. Never use these passwords anywhere
-- other than a local machine.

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
