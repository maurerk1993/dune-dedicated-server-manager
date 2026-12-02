"""Rebuild the fork's reviewed 1.6.0.0 catalogs from local files (no network/VM).

Upstream source: adainrivers/dune-dedicated-server-manager v0.3.19,
commit 87b7833ef71bf5e144e223905713e386efe27436, crates/dune-server-service/data/
License: MIT, copyright gaming.tools (see LICENSE). Fork enrichment: see
THIRD_PARTY_NOTICES.md. Do not reuse these hashes/review decisions for another patch.

Usage: python scripts/merge-blood-and-ice-catalogs.py UPSTREAM_DATA FORK_DATA OUTPUT
Inputs are the three original upstream JSON files and the fork's existing items.json.
Prefer a separate output directory; review results before shipping. Journey actions
remain disabled; XP tags are semantically unchanged. Neither file is regenerated.
"""

import argparse
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
import re


UPSTREAM_SHA256 = {
    "items": "a5bbb72eee6746c8d1cdd3dc57c5562d32ad1a92e11cecda25c7b780edd583a2",
    "vehicles": "2babe47b9efeb7f6f2db4a5ef0faac4a1535a6c29ea2ef8e83bc76771ed5b79d",
    "skill-modules": "9154560ab1b0a3756dbc26b94dc7a27283a3c87d5c504afb63ecfb1358af6cda",
}
BASE_FIELDS = {"id", "name", "source", "category"}
SAFETY_FIELDS = ("gradeable", "tier", "stackMax")
# A D_ prefix, a placeholder/missing localization, a cosmetic, or a new
# schematic/unique is not by itself evidence of deprecation or gradeability.
UNUSED = re.compile(r"not[ _-]?used|do[ _-]?not[ _-]?use|deprecated", re.I)
TEST_IDS = {
    "testaugment", "D_BuildingBlueprint_Sm_StressTest_01", "D_TestContract",
    "D_TestMaterialVariant", "D_TestMeshVariant", "D_TestSwatchClothing01",
    "D_TestEmote", "D_GameplayEffectReplication_TEST", "D_TEST_Phase3_CraftItem_Schematic",
    "QualityLevelTest_Schematic",
}


def unique_by_id(rows):
    result = {}
    for row in rows:
        key = row["id"].casefold()
        if not key or key in result:
            raise ValueError(f"Duplicate or empty upstream ID: {key!r}")
        result[key] = row
    return result


def merge_items(upstream, existing):
    composite = unique_by_id(upstream)
    fork = defaultdict(list)
    for row in existing:
        key = row["id"].casefold()
        if key not in composite:
            raise ValueError(f"Review missing fork ID before removal: {row['id']}")
        unknown = row.keys() - BASE_FIELDS - set(SAFETY_FIELDS) - {"aliases", "availability"}
        if unknown:
            raise ValueError(f"Review unhandled fork metadata for {key}: {unknown}")
        fork[key].append(row)

    result = []
    for key, item in composite.items():
        if item.keys() != BASE_FIELDS:
            raise ValueError(f"Unexpected upstream fields for {key}")
        merged = dict(item)
        previous = fork[key]
        if previous:
            # The composite table is authoritative for names/source/category.
            # Never resolve conflicting fork grant metadata just by row order.
            metadata = [
                {k: row[k] for k in SAFETY_FIELDS if k in row} for row in previous
            ]
            if any(fields != metadata[0] for fields in metadata):
                raise ValueError(f"Conflicting grant metadata on duplicate ID: {key}")
            merged.update(metadata[0])
            aliases = {name for row in previous for name in row.get("aliases", [])}
            if len(previous) > 1:
                aliases.update(row["name"] for row in previous)
            aliases.discard(merged["name"])
            if aliases:
                merged["aliases"] = sorted(aliases)
        if (UNUSED.search(item["id"]) or UNUSED.search(item["name"])
                or item["name"].upper() == "XX_CUT" or item["source"] == "ReferenceItem"
                or item["id"] in TEST_IDS):
            merged["availability"] = "referenceOnly"
        elif any("availability" in row for row in previous):
            raise ValueError(f"Review existing availability before removal: {key}")
        result.append(merged)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("upstream", "fork", "output"):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    data = {}
    for name, expected in UPSTREAM_SHA256.items():
        raw = (args.upstream / f"{name}.json").read_bytes()
        # Allow a Windows git checkout with CRLF line endings.
        if sha256(raw.replace(b"\r\n", b"\n")).hexdigest() != expected:
            raise ValueError(f"{name}.json does not match the reviewed upstream commit")
        data[name] = json.loads(raw)
    data["items"] = merge_items(data["items"], json.loads((args.fork / "items.json").read_bytes()))

    # Do not guess the in-game spelling, change command validation, or suggest
    # an unverified preset. Other polar presets have different literal names.
    wheel = unique_by_id(data["vehicles"])["treadwheel"]
    wheel["templates"].remove("T&_Polar")

    args.output.mkdir(exist_ok=True, parents=True)
    for name, rows in data.items():
        style = {"separators": (",", ":")} if name == "items" else {"indent": 2}
        (args.output / f"{name}.json").write_bytes((json.dumps(rows, **style) + "\n").encode())
        print(f"{name}: {len(rows)} rows")


if __name__ == "__main__":
    main()
