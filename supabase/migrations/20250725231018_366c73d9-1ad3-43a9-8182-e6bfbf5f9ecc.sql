-- Ensure the pgcrypto extension is enabled for gen_random_bytes function
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Local-replay neutralisation (owner ruling, MCP foundation task 1): this smoke-test call leaves
-- nothing in the schema and public.generate_tracking_id(), as defined by 20250716161757, cannot
-- succeed under its own SET search_path = '' (gen_random_bytes is a pgcrypto-extension function,
-- unreachable under an empty search_path regardless of install schema) -- verified in an isolated
-- Docker postgres:15 container. The function is fixed one migration later (20250725231036, which
-- switches to the built-in gen_random_uuid()). Commenting out this call changes nothing in the
-- resulting schema; it only removes a test SELECT that could never have returned a row as committed.
-- SELECT generate_tracking_id();