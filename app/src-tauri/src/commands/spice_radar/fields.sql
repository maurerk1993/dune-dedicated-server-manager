-- psql (in the vendor database container). Typed bindings are supplied only
-- by the radar backend from the validated bundled atlas and game partition.
BEGIN TRANSACTION READ ONLY;
SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '1s';
SET LOCAL idle_in_transaction_session_timeout = '5s';
SET LOCAL enable_seqscan = off;
-- Refuse to read game rows if a patch changes the cheap lookup path.
SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    WHERE i.indrelid = pg_catalog.to_regclass('dune.resourcefield_state')
      AND i.indisprimary AND i.indisvalid AND i.indisready AND i.indislive
      AND i.indpred IS NULL AND i.indnkeyatts = 3
      AND pg_catalog.pg_get_indexdef(i.indexrelid,1,true) = 'field_id'
      AND pg_catalog.pg_get_indexdef(i.indexrelid,2,true) = 'map'
      AND pg_catalog.pg_get_indexdef(i.indexrelid,3,true) = 'dimension_index'
) AS compatible \gset
\if :compatible
\if :need_clock
SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    WHERE i.indrelid = pg_catalog.to_regclass('dune.farm_variables')
      AND i.indisunique AND i.indisvalid AND i.indisready AND i.indislive
      AND i.indpred IS NULL AND i.indnkeyatts = 1
      AND pg_catalog.pg_get_indexdef(i.indexrelid,1,true) = 'one_row'
) AS clock_indexed \gset
\if :clock_indexed
SELECT 'clock', extract(epoch FROM universe_time_timestamp AT TIME ZONE 'UTC'),
       down_time_accumulation, extract(epoch FROM transaction_timestamp())
FROM dune.farm_variables WHERE one_row = true;
\endif
\endif
SELECT field_id, spawn_time, value_remaining
FROM dune.resourcefield_state
WHERE field_id = ANY (:'ids'::bigint[])
  AND map = :'map' AND dimension_index = :'dim'::integer;
\if :need_coverage
-- The stable reusable part of a reviewed large site's ID is its low 42
-- X/Y bits. Altitude and sign occupy the upper 22. Skipping directly to
-- the next signed PK range takes one ordered index seek per occupied band,
-- even when thousands of rows share a height. Never scan by a bit mask.
WITH RECURSIVE bands(n,b) AS (
  (SELECT 1, field_id >> 42 FROM dune.resourcefield_state ORDER BY field_id LIMIT 1)
  UNION ALL
  SELECT n+1, next.id >> 42
  FROM bands CROSS JOIN LATERAL (
    SELECT field_id AS id FROM dune.resourcefield_state
    WHERE field_id >= CASE WHEN b < 2097151 THEN ((b+1) << 42) ELSE NULL::bigint END
    ORDER BY field_id LIMIT 1
  ) AS next
  WHERE n <= 32
)
SELECT count(*) <= 32 AND count(*) * cardinality(:'xys'::bigint[]) <= 256 AS bounded,
       coalesce(array_agg(b), '{}'::bigint[]) AS altitude_bands FROM bands \gset
\if :bounded
-- Materialize <=256 integer keys *before* the game-row query. No joins to
-- the ledger, cross-table scans, game functions, or writes.
SELECT coalesce(array_agg((b << 42) | xy), '{}'::bigint[]) AS expanded_ids
FROM unnest(:'altitude_bands'::bigint[]) z(b), unnest(:'xys'::bigint[]) s(xy) \gset
SELECT 'occupied', field_id & 4398046511103::bigint, min(field_id), count(*)
FROM dune.resourcefield_state
WHERE field_id = ANY (:'expanded_ids'::bigint[])
  AND map = :'map' AND dimension_index = :'dim'::integer
GROUP BY field_id & 4398046511103::bigint;
\echo coverage-complete
\else
\echo coverage-over-budget
\endif
\endif
\echo radar-complete
\endif
ROLLBACK;
