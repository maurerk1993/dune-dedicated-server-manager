"""Compile reviewed *offline* large spice spawners; no SSH, SQL or network.

    python scripts/build-spice-radar-atlas.py --check
    python scripts/build-spice-radar-atlas.py path/to/review.json

The second form prints proposed atlas JSON; it does not replace any files.
See docs/spice-radar-atlas.md for the evidence required to add a layout.
"""

import argparse
from fractions import Fraction
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "scripts/data/spice-radar-reviewed-sites.json"
ATLAS = ROOT / "crates/dune-manager-core/data/spice-radar-layouts.json"
MODELS = {"observedBalanceTransitions", "boundedUniverseClock"}
AXIS_BITS = 21
AXIS_SIGN = 1 << (AXIS_BITS - 1)


def integer(value):
    return type(value) is int


def field_id(x, y, z):
    """Pack the native low 20 bits and independent sign for each 21-bit lane."""
    def lane(coordinate):
        # A raw 21-bit mask would use the wrapped magnitude as the sign near
        # either map edge. The game instead records the original sign.
        return (coordinate & (AXIS_SIGN - 1)) | (AXIS_SIGN if coordinate < 0 else 0)

    return str(lane(x) | (lane(y) << AXIS_BITS) | (lane(z) << (2 * AXIS_BITS)))


def survey_position(site, bounds, tie):
    # Wick's columns are numbered 1-4 within the sector; rows 0-3 from the north.
    # Only the *observations* come from the archive. Quantize against the known
    # centimetre lattice, never decoded 21-bit axes from database field IDs.
    sx, sy = site["subcell"]
    sector = site["sector"]
    if not (integer(sx) and 1 <= sx <= 4 and integer(sy) and 0 <= sy <= 3
            and re.fullmatch(r"[A-I][1-9]", sector)):
        raise ValueError("invalid survey subcell")
    if len(tie) != 2 or any(not integer(t) or t not in (-1, 0, 1) for t in tie):
        raise ValueError("only one centimetre may break a subcell rounding tie")
    west, north, east, south = bounds
    col, row = int(sector[1]) - 1, "IHGFEDCBA".index(sector[0])
    def axis(index, sub, low, high, delta):
        middle = low + Fraction(high - low, 9) * (index + Fraction(2 * sub + 1, 8))
        return round((middle + delta) / 101600) * 101600
    return axis(col, sx - 1, west, east, tie[0]), axis(row, sy, north, south, tie[1]), -4144


def compile_atlas(source):
    if not isinstance(source, dict) or source.get("schemaVersion") != 1:
        raise ValueError("unsupported source version")
    if not isinstance(source.get("layouts"), list):
        raise ValueError("missing layouts")
    result = []
    seen = set()
    anchors = {}
    # Resolve independent positions first; a reused position must refer to one
    # unique *original* anchor in the same sector/build, never a chain of guesses.
    def reuses_site(row):
        return any("reuseSectorFromLayout" in site for site in row["largeSites"])
    for row in sorted(source["layouts"], key=reuses_site):
        build, layout = row["build"], row["layout"]
        if not isinstance(build, str) or not re.fullmatch(r"[0-9]+-[0-9]+-shipping", build):
            raise ValueError("expected an exact versioned game image tag")
        if not integer(layout) or not 0 <= layout <= 255 or (build, layout) in seen:
            raise ValueError("invalid or duplicate layout")
        seen.add((build, layout))
        if row.get("allLargeSitesReviewed") is not True:
            raise ValueError("incomplete or unreviewed layout")
        west, north, east, south = row["sectorBoundsCm"]
        if not all(integer(v) for v in (west, north, east, south)) or not (west < east and north < south):
            raise ValueError("invalid sector bounds (east/south exclusive)")
        sites = row["largeSites"]
        if not isinstance(sites, list) or not 1 <= len(sites) <= 32:
            raise ValueError("review a nonempty, bounded large-spawner set")
        pits, packed_xy = [], set()
        for site in sites:
            if "reuseSectorFromLayout" in site:
                origin = site["reuseSectorFromLayout"]
                previous = anchors.get((build, origin, site["sector"]), [])
                if not integer(origin) or "subcell" in site or "positionCm" in site or len(previous) != 1:
                    raise ValueError("missing or ambiguous original anchor in this build/sector")
                x, y, z = previous[0]
            elif "subcell" in site:
                if "positionCm" in site or "surveyTieBreakCm" not in row:
                    raise ValueError("ambiguous survey position")
                x, y, z = survey_position(site, row["sectorBoundsCm"], row["surveyTieBreakCm"])
            else:
                x, y, z = site["positionCm"]
            if not all(integer(v) for v in (x, y, z)) or not (west <= x < east and north <= y < south):
                raise ValueError("invalid world position")
            col, line = 9 * (x - west) // (east - west), 9 * (y - north) // (south - north)
            sector = f"{'IHGFEDCBA'[line]}{col + 1}"
            if site["sector"] != sector:
                raise ValueError(f"world position and independently checked sector disagree: {sector}")
            horizontal_key = field_id(x, y, 0)
            if horizontal_key in packed_xy:
                raise ValueError("duplicate/aliased field or world position")
            packed_xy.add(horizontal_key)
            if "reuseSectorFromLayout" not in site:
                anchors.setdefault((build, layout, sector), []).append((x, y, z))
            known = site.get("verifiedFieldId")
            if "verifiedHeightCm" in site:
                # Keep the reviewed unwrapped XY (and its source) separate from
                # the exact observed height. Never promote a height guess.
                height = site["verifiedHeightCm"]
                if known is None or not integer(height) or not -AXIS_SIGN <= height < AXIS_SIGN:
                    raise ValueError("verified height needs a valid signed height and exact field ID")
                z = height
            fid = field_id(x, y, z)
            if known is not None and known != fid:
                raise ValueError("field ID does not agree with packed reviewed coordinates")
            pit = {"fieldId": known, "x": (x - west) / (east - west), "y": (y - north) / (south - north)}
            if known is None:
                pit["candidateFieldId"] = fid
            pits.append(pit)
        entry = {"build": build, "layout": layout, "pits": pits}
        if "activityModel" in row:
            if row["activityModel"] not in MODELS:
                raise ValueError("unknown live activity calibration")
            entry["activityModel"] = row["activityModel"]
        result.append(entry)
    return {"schemaVersion": 1, "layouts": sorted(result, key=lambda row: (row["build"], row["layout"]))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", nargs="?", type=Path, default=SOURCE)
    parser.add_argument("--check", action="store_true", help="compare with the bundled atlas")
    args = parser.parse_args()
    atlas = compile_atlas(json.loads(args.source.read_text(encoding="utf-8")))
    if args.check:
        if atlas != json.loads(ATLAS.read_text(encoding="utf-8")):
            sys.exit("Bundled Spice Radar atlas differs from the reviewed coordinates.")
    else:
        print(json.dumps(atlas, indent=2))


if __name__ == "__main__":
    main()
