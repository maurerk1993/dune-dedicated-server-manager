-- psql (in the vendor database container). Typed bindings are supplied only
-- by the radar backend from the validated bundled atlas and game partition.
BEGIN TRANSACTION READ ONLY;
SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '1s';
SET LOCAL idle_in_transaction_session_timeout = '5s';
SET LOCAL enable_seqscan = off;
SET LOCAL row_security = off;
\if :{?need_off_atlas}
\else
\set need_off_atlas false
\endif
-- Refuse to read game rows if a patch changes the cheap lookup path.
SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class idx ON idx.oid = i.indexrelid
    JOIN pg_catalog.pg_am am ON am.oid = idx.relam AND am.amname = 'btree'
    JOIN pg_catalog.pg_class tbl ON tbl.oid = i.indrelid
    WHERE i.indrelid = pg_catalog.to_regclass('dune.resourcefield_state')
      AND tbl.relkind = 'r' AND NOT tbl.relhassubclass
      AND NOT tbl.relrowsecurity AND NOT tbl.relforcerowsecurity
      AND NOT EXISTS (
          SELECT 1 FROM pg_catalog.pg_inherits h WHERE h.inhparent = tbl.oid
      )
      AND i.indisprimary AND i.indisvalid AND i.indisready AND i.indislive
      AND i.indpred IS NULL AND i.indnkeyatts = 3
      AND i.indoption::text = '0 0 0'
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
-- One ordered walk of the signed primary key. The 129th visible row is a
-- sentinel, not evidence: keep at most 128 rows' worth of coverage and
-- discard every occupancy result on overflow. Materialize the cap before
-- filtering by map, dimension or horizontal key so a dirty/large ledger
-- cannot skip an unknown number of unrelated rows to find a match. Project
-- field state from that same walk so no second scan is needed to resolve a
-- candidate whose verified horizontal position has a different height.
WITH ledger AS MATERIALIZED (
    SELECT field_id, map, dimension_index, spawn_time, value_remaining
    FROM dune.resourcefield_state
    WHERE field_id >= '-9223372036854775808'::bigint
    ORDER BY field_id, map, dimension_index
    LIMIT 129
), coverage AS MATERIALIZED (
    SELECT count(*) < 129 AS complete FROM ledger
), occupied AS MATERIALIZED (
    SELECT field_id & 4398046511103::bigint AS xy, min(field_id) AS min_id, count(*) AS entries,
           min(spawn_time) AS spawn_time, min(value_remaining) AS value_remaining
    FROM ledger
    WHERE (SELECT complete FROM coverage)
      AND map = :'map' AND dimension_index = :'dim'::integer
      AND (field_id & 4398046511103::bigint) = ANY (:'xys'::bigint[])
    GROUP BY field_id & 4398046511103::bigint
), off_atlas AS MATERIALIZED (
    -- Same materialized ledger; no additional game-table scan. The stock
    -- Medium capacity is 150,000 and Large capacity is 2,500,000. Being in
    -- that narrow band is evidence of size, not game-side tier or liveness.
    SELECT field_id & 4398046511103::bigint AS xy, field_id, spawn_time, value_remaining
    FROM ledger
    WHERE :'need_off_atlas'::boolean AND (SELECT complete FROM coverage)
      AND map = :'map' AND dimension_index = :'dim'::integer
      AND (field_id & 4398046511103::bigint) <> ALL (:'xys'::bigint[])
      AND value_remaining > 150000 AND value_remaining <= 2500000
    ORDER BY field_id
    LIMIT 9
), off_atlas_count AS MATERIALIZED (
    SELECT count(*) AS entries FROM off_atlas
), off_atlas_unique AS (
    SELECT *, count(*) OVER (PARTITION BY xy) AS at_xy FROM off_atlas
)
SELECT line FROM (
    SELECT 0 AS position, xy AS sort_key, 'occupied|' || xy || '|' || min_id || '|' || entries AS line
    FROM occupied
    UNION ALL
    -- Only a single row at the horizontal key can identify its full ID.
    -- Already requested exact IDs use the existing result above.
    SELECT 1, xy, 'covered-field|' || xy || '|' || min_id || '|' || spawn_time || '|' || value_remaining
    FROM occupied
    WHERE entries = 1 AND NOT (min_id = ANY (:'ids'::bigint[]))
    UNION ALL
    SELECT 2, field_id, 'off-atlas|' || field_id || '|' || spawn_time || '|' || value_remaining
    FROM off_atlas_unique
    WHERE at_xy = 1 AND (SELECT entries < 9 FROM off_atlas_count)
    UNION ALL
    SELECT 3, NULL::bigint, 'off-atlas-over-budget'
    FROM off_atlas_count WHERE entries = 9
    UNION ALL
    SELECT 4, NULL::bigint, CASE WHEN complete THEN 'coverage-complete' ELSE 'coverage-over-budget' END
    FROM coverage
) reply
ORDER BY position, sort_key;
\endif
\echo radar-complete
\endif
ROLLBACK;
