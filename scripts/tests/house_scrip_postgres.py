"""Exercise the House Scrip transaction in an isolated PostgreSQL fixture.

    python -B scripts/tests/house_scrip_postgres.py
    python -B scripts/tests/house_scrip_postgres.py --vendor-definition .tmp/house-scrip-verify/adjust-native.sql

Requires a cached local postgres:17-alpine Docker image. No downloads, mounts,
published ports, production profiles or routes. The optional native routine must
be the exact privately reviewed definition in an ignored .tmp file.
"""

import argparse
import hashlib
import os
from pathlib import Path
import subprocess
import time
import uuid

from spice_radar_ledger_postgres import ROOT, local_docker


NATIVE_FINGERPRINT = "06fba72c26a1fc276134adc44a14cb8c"

# Only the observed schema shape, with synthetic character data.
SCHEMA = """
CREATE SCHEMA house_scrip_test;
CREATE TABLE house_scrip_test.proof (nonce text PRIMARY KEY);
CREATE SCHEMA dune;
CREATE TYPE dune.virtualwallettype AS ENUM ('Solaris', 'HouseCredit');
CREATE TYPE dune.actorstate AS ENUM ('Default', 'Travel');
CREATE TYPE dune.playerconnectionstatus AS ENUM ('Offline', 'LoggingOut', 'Online');
CREATE TYPE dune.characterstate AS ENUM ('Active', 'Deleted');
CREATE TABLE dune.actors (
    id bigint PRIMARY KEY,
    owner_account_id bigint,
    class text,
    state dune.actorstate NOT NULL DEFAULT 'Default'
);
CREATE TABLE dune.encrypted_player_state (
    id bigint PRIMARY KEY,
    account_id bigint NOT NULL,
    encrypted_character_name bytea NOT NULL,
    player_controller_id bigint REFERENCES dune.actors(id) ON DELETE SET NULL,
    online_status dune.playerconnectionstatus NOT NULL DEFAULT 'Offline',
    character_state dune.characterstate NOT NULL DEFAULT 'Active',
    last_avatar_activity timestamp with time zone,
    last_login_time timestamp with time zone,
    reconnect_grace_period_end timestamp without time zone,
    logoff_persistence_end_time timestamp without time zone,
    server_id text
);
CREATE INDEX ON dune.encrypted_player_state(player_controller_id);
CREATE FUNCTION dune.decrypt_user_data(value bytea) RETURNS text
    LANGUAGE sql IMMUTABLE AS $$ SELECT pg_catalog.convert_from(value, 'UTF8') $$;
CREATE VIEW dune.player_state AS
    SELECT id, account_id, dune.decrypt_user_data(encrypted_character_name) AS character_name,
           player_controller_id, online_status,
           last_avatar_activity, last_login_time, reconnect_grace_period_end,
           logoff_persistence_end_time, server_id, character_state
    FROM dune.encrypted_player_state WHERE character_state = 'Active';
CREATE TABLE dune.player_virtual_currency_balances (
    player_controller_id bigint REFERENCES dune.actors(id) ON DELETE CASCADE,
    currency_id dune.virtualwallettype,
    balance bigint NOT NULL,
    PRIMARY KEY (player_controller_id, currency_id)
);
"""

# Original test double. It does not copy, expose, or claim to replace Funcom's
# implementation. A separate optional rehearsal uses the reviewed native body.
TEST_ROUTINE = """
CREATE FUNCTION dune.adjust_player_virtual_currency_balance(
    target bigint, currency dune.virtualwallettype, increment_by bigint
) RETURNS bigint LANGUAGE plpgsql VOLATILE AS $fixture$
BEGIN
    IF currency <> 'HouseCredit' OR increment_by <= 0 THEN
        RAISE EXCEPTION 'unexpected currency or delta in fixture';
    END IF;
    INSERT INTO dune.player_virtual_currency_balances AS wallet
      VALUES (target, currency, increment_by)
      ON CONFLICT (player_controller_id, currency_id)
      DO UPDATE SET balance = wallet.balance + excluded.balance;
    RETURN increment_by;
END
$fixture$;
"""


def psql(docker, container, sql, db="dune_scrip_fixture"):
    return docker(
        "exec", "-i", container, "sh", "-c",
        # Python text pipes use CRLF on Windows. A line ending within the
        # dollar-quoted vendor body changes its reviewed fingerprint.
        "tr -d '\\r' | psql -XqAt -U postgres -d \"$1\" -v ON_ERROR_STOP=1",
        "fixture", db, sql=sql,
    ).stdout.strip()


def optional_native(path):
    if path is None:
        return TEST_ROUTINE
    path = path.resolve(strict=True)
    scratch = (ROOT / ".tmp").resolve()
    if not path.is_relative_to(scratch) or path.suffix != ".sql" or path.stat().st_size > 16384:
        raise ValueError("expected a small private .sql definition under the ignored repository .tmp")
    ignore = subprocess.run(
        ["git", "check-ignore", "--quiet", "--", path.relative_to(ROOT).as_posix()],
        cwd=ROOT, timeout=10, check=False,
    )
    if ignore.returncode != 0:
        raise ValueError("vendor definition must remain outside version control")
    definition = path.read_text(encoding="utf-8-sig").strip()
    # Pass only the expected dollar-quoted DDL, not arbitrary psql input.
    prefix = "CREATE OR REPLACE FUNCTION dune.adjust_player_virtual_currency_balance("
    if (not definition.startswith(prefix) or definition.count("$function$") != 2
            or definition.rsplit("$function$", 1)[-1].strip() not in ("", ";")
            or any(line.lstrip().startswith("\\") for line in definition.splitlines())):
        raise ValueError("expected only the one reviewed server routine definition")
    body = definition.split("$function$")[1]
    if hashlib.md5(body.encode("utf-8")).hexdigest() != NATIVE_FINGERPRINT:
        raise ValueError("vendor routine body differs from the one reviewed on the server")
    return definition.rstrip(";") + ";\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--vendor-definition", type=Path)
    args = parser.parse_args()
    definition = optional_native(args.vendor_definition)
    docker = local_docker()
    nonce = uuid.uuid4().hex
    container = "house-scrip-sql-fixture-" + nonce
    started = False
    try:
        # The helper already strips Docker environment overrides and restricts
        # the daemon endpoint to a local Unix socket / Windows named pipe.
        start = docker(
            "run", "-d", "--rm", "--pull=never", "--network", "none", "--name", container,
            "--label", "dev.dune.house-scrip.fixture=" + nonce,
            "--tmpfs", "/var/lib/postgresql/data",
            "-e", "POSTGRES_HOST_AUTH_METHOD=trust",
            "postgres:17-alpine",
        )
        started = True
        for _ in range(30):
            ready = docker(
                "exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "postgres", check=False
            )
            if ready.returncode == 0:
                break
            time.sleep(1)
        else:
            raise RuntimeError("isolated House Scrip fixture PostgreSQL did not start")
        psql(docker, container, "CREATE DATABASE dune_scrip_fixture;", db="postgres")
        psql(docker, container, SCHEMA + f"INSERT INTO house_scrip_test.proof VALUES ('{nonce}');")
        psql(docker, container, definition)
        fingerprint = psql(docker, container, """
            SELECT pg_catalog.md5(prosrc) FROM pg_catalog.pg_proc
            WHERE oid = 'dune.adjust_player_virtual_currency_balance(bigint,dune.virtualwallettype,bigint)'::regprocedure;
        """)
        if args.vendor_definition and fingerprint != NATIVE_FINGERPRINT:
            raise RuntimeError("native routine differs from the one reviewed on the server")
        env = os.environ.copy()
        env.update(DUNE_SCRIP_FIXTURE="1", DUNE_SCRIP_FIXTURE_NONCE=nonce,
                   DUNE_SCRIP_FIXTURE_ENDPOINT=start.args[2], DUNE_SCRIP_FIXTURE_HASH=fingerprint)
        subprocess.run(
            ["cargo", "test", "--locked", "--offline", "-p", "dune-server-service",
             "isolated_house_scrip_grants", "--", "--ignored", "--nocapture"],
            cwd=ROOT, env=env, check=True, timeout=300,
        )
        print("PASS: isolated House Scrip transaction exercised with "
              + ("the exact reviewed vendor routine." if args.vendor_definition else "an original fixture routine."))
    except subprocess.CalledProcessError as exc:
        # Never echo failed psql input or credentials.
        raise RuntimeError("isolated House Scrip fixture command failed") from exc
    finally:
        if started:
            docker("stop", "--time", "1", container)


if __name__ == "__main__":
    main()
