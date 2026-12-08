"""Shared local-only Docker runner for opt-in integration fixtures."""

import os
from pathlib import Path
import re
import subprocess


ROOT = Path(__file__).resolve().parents[2]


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
