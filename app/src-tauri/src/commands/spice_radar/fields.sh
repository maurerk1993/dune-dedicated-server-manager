# The Rust caller adds only validated integers for DIM/PART/FIELD_IDS, safe
# build/container identity atoms, and the static read-only psql script.
[ "$run" = "$EXPECTED_RUN" ] && [ "$build" = "$EXPECTED_BUILD" ] && [ "$part" = "$EXPECTED_PART" ] && [ "$dim" = "$EXPECTED_DIM" ] || exit 21
db=$(k get pods -l role=igw-database --field-selector=status.phase=Running -o 'jsonpath={range .items[*]}{.metadata.name}{"|"}{.metadata.deletionTimestamp}{"|"}{.status.containerStatuses[?(@.name=="database")].ready}{"\n"}{end}')
db=$(printf '%s\n' "$db" | awk -F'|' '$2=="" && $3=="true" {n++;print $1} END {if(n!=1)exit 1}') || exit 23
k exec -i "$db" -c database -- sh -c '
  export PGCONNECT_TIMEOUT=3 PGPASSWORD="$POSTGRES_PASSWORD"
  export PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=5000 -c lock_timeout=1000 -c idle_in_transaction_session_timeout=5000"
  exec /usr/local/bin/psql -X -qAtw -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 15432 -U "$POSTGRES_USER" -d dune -v "ids=$1" -v "dim=$2" -v "map=$3" -v "need_clock=$4" -v "xys=$5" -v "need_coverage=$6" -v "need_off_atlas=$7"
' radar "$FIELD_IDS" "$dim" "$FIELD_MAP" "$NEED_CLOCK" "$SPATIAL_XYS" "$NEED_COVERAGE" "$NEED_OFF_ATLAS" <<'RADAR_SQL'
