"""Opt-in integration fixture for the exact shipped radar SQL; never connects to a VM.

Run: python scripts/tests/spice_radar_ledger_postgres.py
Requires a running local Docker engine with postgres:17-alpine already cached.
No download, host mounts, ports, saved credentials, or persistent database.
"""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import time
import uuid


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "app/src-tauri/src/commands/spice_radar/fields.sql"
KEY_XY = 984_321
OTHER_XY = 4_126_417
DIMENSION = 0
MAP = "DeepDesert"


def key(height, xy=KEY_XY):
    return (height << 42) | xy


def local_docker():
    # Inspect local context metadata, not a daemon. These variables can
    # override --host or change how the Docker CLI reaches its endpoint.
    env = os.environ.copy()
    for k in ("DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_TLS", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH"):
        env.pop(k, None)
    endpoint = subprocess.run(
        ["docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}"],
        text=True, capture_output=True, check=True, timeout=10, env=env,
    ).stdout.strip()
    valid_npipe = bool(re.fullmatch(r"npipe:////\./pipe/[A-Za-z0-9_.-]+", endpoint))
    valid_unix = bool(re.fullmatch(r"unix:///(?:[A-Za-z0-9_.-]+/)*[A-Za-z0-9_.-]+", endpoint))
    valid_unix = valid_unix and not {".", ".."}.intersection(endpoint.removeprefix("unix:///").split("/"))
    if not (valid_npipe or valid_unix) or endpoint.rsplit("/", 1)[-1] in (".", ".."):
        raise RuntimeError("This fixture requires a local Docker Unix socket or Windows named pipe")

    def run(*args, sql=None, check=True):
        return subprocess.run(
            ["docker", "--host", endpoint, *args],
            input=sql,
            text=True,
            capture_output=True,
            check=check,
            timeout=30,
            env=env,
        )

    return run


def psql(docker, container, sql, *, ids=(), xys=(), need_coverage=True, need_off_atlas=False):
    def pgarray(ints):
        return "{" + ",".join(str(i) for i in ints) + "}"

    return docker(
        "exec", "-i", container, "psql", "-XqAt", "-U", "postgres", "-d", "postgres",
        "-v", "ON_ERROR_STOP=1",
        "-v", f"ids={pgarray(ids)}",
        "-v", f"xys={pgarray(xys)}",
        "-v", "need_clock=false",
        "-v", f"need_coverage={str(need_coverage).lower()}",
        *([] if need_off_atlas is None else ("-v", f"need_off_atlas={str(need_off_atlas).lower()}")),
        "-v", f"map={MAP}",
        "-v", f"dim={DIMENSION}",
        sql=sql,
    ).stdout.strip()


def reset(docker, container, rows=(), pk="field_id,map,dimension_index"):
    columns = """
        field_id bigint, map text, dimension_index integer,
        spawn_time double precision NOT NULL DEFAULT 6200,
        value_remaining bigint NOT NULL DEFAULT 2500000
    """
    values = ",".join(f"({fid},'{map_name}',{dim})" for fid, map_name, dim in rows)
    inserts = f"INSERT INTO dune.resourcefield_state(field_id,map,dimension_index) VALUES {values};" if values else ""
    psql(docker, container, f"""
      CREATE SCHEMA IF NOT EXISTS dune;
      DROP TABLE IF EXISTS dune.resourcefield_state;
      CREATE TABLE dune.resourcefield_state ({columns}, PRIMARY KEY ({pk}));
      {inserts}
      VACUUM (ANALYZE) dune.resourcefield_state;
    """)


def expect(actual, *lines):
    assert actual.splitlines() == list(lines), (actual, lines)


def explain_coverage(docker, container, sql):
    return json.loads(psql(docker, container, f"""
      BEGIN READ ONLY;
      SET LOCAL enable_seqscan = off;
      EXPLAIN (ANALYZE, FORMAT JSON, TIMING OFF)
      {sql}
      ROLLBACK;
    """, xys=(KEY_XY, OTHER_XY), need_off_atlas=True))[0]["Plan"]


def walk(plan):
    yield plan
    for child in plan.get("Plans", ()):
        yield from walk(child)


def exercise_off_atlas(docker, container, source):
    xys = (KEY_XY, OTHER_XY)
    known_id, known_elsewhere_height = key(11), key(12, OTHER_XY)
    lowest = key(-4, 100)
    peak = key(1, 101)
    medium = key(2, 102)
    too_large = key(3, 103)
    ambiguous = (key(4, 104), key(5, 104))
    other_map = key(6, 105)
    other_dimension = key(7, 106)
    reset(docker, container, [
        *((fid, MAP, DIMENSION) for fid in
          (known_id, known_elsewhere_height, lowest, peak, medium, too_large, *ambiguous)),
        (other_map, "HaggaBasin", DIMENSION), (other_dimension, MAP, DIMENSION + 1),
    ])
    psql(docker, container, f"""
      UPDATE dune.resourcefield_state
      SET value_remaining = CASE field_id WHEN {lowest} THEN 150001
                                          WHEN {medium} THEN 150000
                                          WHEN {too_large} THEN 2500001 END
      WHERE field_id IN ({lowest},{medium},{too_large});
    """)
    exact = f"{known_id}|6200|2500000"
    occupancy = (f"occupied|{KEY_XY}|{known_id}|1", f"occupied|{OTHER_XY}|{known_elsewhere_height}|1",
                 f"covered-field|{OTHER_XY}|{known_elsewhere_height}|6200|2500000")
    complete = ("coverage-complete", "radar-complete")
    expect(psql(docker, container, source, ids=(known_id,), xys=xys, need_off_atlas=True),
           exact, *occupancy, f"off-atlas|{lowest}|6200|150001", f"off-atlas|{peak}|6200|2500000", *complete)
    for disabled in (False, None):
        expect(psql(docker, container, source, ids=(known_id,), xys=xys, need_off_atlas=disabled),
               exact, *occupancy, *complete)
    expect(psql(docker, container, source, ids=(known_id,), xys=xys, need_off_atlas=True, need_coverage=False),
           exact, "radar-complete")

    # Eight visible candidates are permitted. A ninth distinct qualifying
    # record suppresses all off-atlas rows but leaves exact/coverage evidence.
    extra = [key(15 + i, 110 + i) for i in range(9)]
    all_off_atlas = [(fid, MAP, DIMENSION) for fid in extra]
    reset(docker, container, [*all_off_atlas[:8], (known_id, MAP, DIMENSION)])
    expect(psql(docker, container, source, ids=(known_id,), xys=xys, need_off_atlas=True),
           exact, occupancy[0], *(f"off-atlas|{fid}|6200|2500000" for fid in extra[:8]), *complete)
    reset(docker, container, [*all_off_atlas, (known_id, MAP, DIMENSION)])
    expect(psql(docker, container, source, ids=(known_id,), xys=xys, need_off_atlas=True),
           exact, occupancy[0], "off-atlas-over-budget", *complete)

    # Even one otherwise valid early candidate is not safe to return if
    # the global scan hit its 129th row, including another map's rows.
    filler = [(key(201 + i, 200), "HaggaBasin", DIMENSION + 1) for i in range(127)]
    reset(docker, container, [*filler, (lowest, MAP, DIMENSION), (known_id, MAP, DIMENSION)])
    expect(psql(docker, container, source, ids=(known_id,), xys=xys, need_off_atlas=True),
           exact, "coverage-over-budget", "radar-complete")


def exercise(docker, container, source, baseline=None):
    exercise_off_atlas(docker, container, source)
    xys = (KEY_XY, OTHER_XY)
    reset(docker, container)
    expect(psql(docker, container, source, xys=xys), "coverage-complete", "radar-complete")

    # Fill 124 distinct height bands. Hits on another map or dimension share
    # an exact field ID but must contribute neither rows nor multiplicity.
    first, second, out_of_scope = key(-500), key(-170), key(-169)
    filler = [(key(i, OTHER_XY + 1), MAP, DIMENSION) for i in range(124)]
    rows = filler + [
        (first, MAP, DIMENSION),
        (second, MAP, DIMENSION),
        (out_of_scope, "HaggaBasin", DIMENSION),
        (second, MAP, DIMENSION + 1),
    ]
    reset(docker, container, rows)
    actual = psql(docker, container, source, ids=(second, out_of_scope), xys=xys)
    expect(actual, f"{second}|6200|2500000", f"occupied|{KEY_XY}|{first}|2",
           "coverage-complete", "radar-complete")
    expect(psql(docker, container, source, ids=(second,), xys=xys, need_coverage=False),
           f"{second}|6200|2500000", "radar-complete")

    # An alternate height at the same XY returns exactly one additional state
    # from the complete snapshot, even with the same key in another instance.
    # A miss at the provisional XYZ must not hide that persisted deposit.
    provisional = key(-501)
    alternate = key(5, OTHER_XY)
    reset(docker, container, [*filler, (first, MAP, DIMENSION), (alternate, MAP, DIMENSION),
                               (first, "HaggaBasin", DIMENSION), (first, MAP, DIMENSION + 1)])
    psql(docker, container, f"""
      UPDATE dune.resourcefield_state SET spawn_time = 1234.25, value_remaining = 88000
      WHERE field_id = {first} AND map = '{MAP}' AND dimension_index = {DIMENSION};
    """)
    expect(psql(docker, container, source, ids=(provisional, alternate), xys=xys),
           f"{alternate}|6200|2500000",
           f"occupied|{KEY_XY}|{first}|1", f"occupied|{OTHER_XY}|{alternate}|1",
           f"covered-field|{KEY_XY}|{first}|1234.25|88000", "coverage-complete", "radar-complete")
    expect(psql(docker, container, source, ids=(provisional, alternate), xys=xys, need_coverage=False),
           f"{alternate}|6200|2500000", "radar-complete")

    # The 129th row is itself a candidate in the selected instance. Overflow
    # suppresses both it and the early matches, but preserves exact lookups,
    # including the exact hit at the end.
    last = key(900, OTHER_XY)
    reset(docker, container, [*rows, (last, MAP, DIMENSION)])
    actual = psql(docker, container, source, ids=(last,), xys=xys)
    expect(actual, f"{last}|6200|2500000", "coverage-over-budget", "radar-complete")
    expect(psql(docker, container, source, ids=(provisional,), xys=xys),
           "coverage-over-budget", "radar-complete")

    reset(docker, container, rows, pk="map,dimension_index,field_id")
    expect(psql(docker, container, source, ids=(second,), xys=xys))

    # Row filtering or inherited data would make a complete-looking read
    # unsafe to interpret as true absence.
    reset(docker, container, rows)
    psql(docker, container, """
      ALTER TABLE dune.resourcefield_state ENABLE ROW LEVEL SECURITY;
      CREATE POLICY omit_rows ON dune.resourcefield_state USING (false);
    """)
    expect(psql(docker, container, source, ids=(second,), xys=xys))
    psql(docker, container, """
      ALTER TABLE dune.resourcefield_state DISABLE ROW LEVEL SECURITY;
      CREATE TABLE dune.child_resourcefield_state () INHERITS (dune.resourcefield_state);
    """)
    expect(psql(docker, container, source, ids=(second,), xys=xys))
    psql(docker, container, "DROP TABLE dune.child_resourcefield_state;")

    if baseline is not None:
        expect(psql(docker, container, baseline, ids=(second,), xys=xys),
               f"{second}|6200|2500000", "coverage-over-budget", "radar-complete")

    # A large ledger with mostly unneeded rows makes any accidental filtering
    # before LIMIT, sort-before-limit or sequential scan visible in the plan.
    reset(docker, container)
    psql(docker, container, """
      INSERT INTO dune.resourcefield_state(field_id,map,dimension_index)
      SELECT (h::bigint << 42) | 200, 'HaggaBasin', 1 FROM generate_series(-4000,4000) h;
      VACUUM (ANALYZE) dune.resourcefield_state;
    """)
    coverage = source.split("\\if :need_coverage\n", 1)[1].split("\\endif", 1)[0]
    tree = list(walk(explain_coverage(docker, container, coverage)))
    assert all(node["Node Type"] != "Seq Scan" for node in tree), tree
    limits = [node for node in tree if node.get("Subplan Name") == "CTE ledger"]
    assert len(limits) == 1 and limits[0]["Node Type"] == "Limit", limits
    assert limits[0]["Actual Rows"] == 129
    scan, = limits[0]["Plans"]
    assert scan["Node Type"] == "Index Scan", scan
    assert scan["Index Name"] == "resourcefield_state_pkey", scan
    assert scan["Actual Rows"] == 129 and "Filter" not in scan, scan
    assert sum(node.get("Relation Name") == "resourcefield_state" for node in tree) == 1, tree

    if baseline is not None:
        old_sql = "WITH RECURSIVE bands" + baseline.split("WITH RECURSIVE bands", 1)[1]
        old_sql = old_sql.split("\\gset", 1)[0].strip() + ";"
        old_tree = list(walk(explain_coverage(docker, container, old_sql)))
        bands = [node for node in old_tree if node.get("Subplan Name") == "CTE bands"]
        assert len(bands) == 1 and bands[0]["Actual Rows"] == 33, bands
        assert not any(node["Node Type"] == "Seq Scan" for node in old_tree), old_tree
        print("PASS: v0.11.0 stopped at its 33rd distinct elevation even on the "
              "128-row fixture; candidate absence now resolves under the cap.")

    print("PASS: real PostgreSQL; empty/128/129 rows, signed IDs, >32 heights, "
          "unique alternate heights, overlap, map/dimension isolation, wrong PK, "
          "no fallback state on overflow/conflict, exact evidence on overflow, and one 129-row PK scan.")
    print("PASS: off-atlas option, quantity boundaries, known XY at any height, scope, ambiguity, "
          "eight/nine result cap, and no candidates on incomplete coverage.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--compare-v0.11.0", dest="compare_release", action="store_true",
                        help="also compare the original query from the local v0.11.0 tag")
    args = parser.parse_args()
    baseline = None
    if args.compare_release:
        baseline = subprocess.run(
            ["git", "show", "v0.11.0:" + SCRIPT.relative_to(ROOT).as_posix()],
            cwd=ROOT, text=True, capture_output=True, check=True, timeout=10,
        ).stdout
    docker = local_docker()
    name = "spice-radar-sql-fixture-" + uuid.uuid4().hex[:12]
    started = False
    try:
        docker(
            "run", "-d", "--rm", "--pull=never", "--network", "none", "--name", name,
            "--tmpfs", "/var/lib/postgresql/data",
            "-e", "POSTGRES_HOST_AUTH_METHOD=trust",
            "postgres:17-alpine",
        )
        started = True
        for _ in range(30):
            ready = docker(
                "exec", name, "pg_isready", "-h", "127.0.0.1", "-U", "postgres", check=False
            )
            if ready.returncode == 0:
                break
            time.sleep(1)
        else:
            raise RuntimeError("Isolated fixture PostgreSQL did not start")
        exercise(docker, name, SCRIPT.read_text(encoding="utf-8"), baseline=baseline)
    except subprocess.CalledProcessError as exc:
        raise RuntimeError(exc.stderr or exc.stdout) from exc
    finally:
        if started:
            docker("stop", "--time", "1", name)


if __name__ == "__main__":
    main()
