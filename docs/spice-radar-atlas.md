# Spice Radar: maintaining the large-pit atlas

The atlas is just a list of **possible large spice pit sites**. It has no active
pit, player data, screenshots, live readings, server addresses, or clock history.
The manager selects it by the exact versioned game image tag **and** the layout
reported by the Deep Desert process. Never select a layout from a calendar or
carry last week's sites into an unknown rotation.

## Coverage and calibration

Build `2196818-0-shipping`: **all 12 known layouts**, 57 layout/site entries
in total. The sets vary from three to six sites. An unreviewed layout or
different build is unavailable, not an empty or inactive desert.

For layouts other than 05 and 07, the reviewed inputs are the **large-pit sector and
4×4 subcell observations only** from the
[pinned DST-DuneServerTool community survey](https://github.com/coastal-ms/DST-DuneServerTool/blob/b6aab5862fcd0ef15539f8c5e4903dd3bb70ef6a/webui/src/data/wickmaps.json).
We project each observed subcell's center onto the 101,600 cm world lattice.
At an exact half-step the source observation permits two positions; the
recorded ±1 cm tie-break chooses the side whose **whole layout** matches the
independent game-file reference. No positions in this path come from the check
dataset. Counts, positions, and sectors were compared, not just names. The
remaining layouts were corroborated offline. Layouts 05 and 06 have positive
field-record calibration. Other builds are not automatically supported.

For this build, Funcom's persisted coordinate key uses three 21-bit lanes.
Each lane contains the low 20 bits of the rounded coordinate in centimetres
and a separately set sign bit. Applying a 21-bit two's-complement mask to
the coordinate instead can change the key at the map edges, as at I5 in
Layout 06. Correcting the encoding affects 17 keys across nine layouts; the
unwrapped positions and map pins do not change. The compiler checks for
horizontal key collisions within each layout.

**Layout 07 is a separate reconstruction.** The Coastal survey marks its
three apparent sites as incomplete, approximate transcription. We discarded
them. A [contemporaneous in-game observation](https://www.reddit.com/r/duneawakening/comments/1qdu7rw/comment/nzsh75o/)
instead describes four sectors, matching the independently labeled layout 07.
For each sector, we enumerated only the anchors already identified from the
other surveyed layouts. F3 had a single known anchor; I1, I9 and F9 each had
two. Comparison with the independent [layout release](https://github.com/AdrianDittmann/dune-awakening-map/releases/tag/v1.7.0)
selected one previously established position in each case. No new coordinates
were imported: the source file explicitly links each position to its surveyed
layout. The result is an offline corroboration, not a live test of layout 07.

The read-only `boundedUniverseClock` calibration checks a conservative time
interval, not an exact spawn age. Unknown or overlapping periods do not
establish that a historical database record is active this week.

The matching build's operator settings specifically make the large field type
eligible for the giant worm. The Deep Desert's default cap is one active Large
field, but operators can change that cap; neither the cap nor an assumption
that exactly one pit must be active is evidence of a blow. No per-pit worm
threat percentage has been verified.

## Layout 05: live calibration

Build `2196818-0-shipping`, layout 05: five sites. We located the five large
markers on a supplied 9×9 grid, projected them into the Deep Desert sector
frame, and checked their world positions against the 101,600 cm placement
lattice. **The screenshot alone is not precise enough to assign a field ID.**
We cross-checked the sectors, large-field classification, count, and unwrapped
XY against an independent [game-file map release](https://github.com/AdrianDittmann/dune-awakening-map/releases/tag/v1.7.0).
That reference's Deep Desert data predates the patch and is corroboration,
not a blanket compatibility claim. None of its datasets, terrain, artwork,
or screenshots are bundled. The separate licensed survey inputs are credited
in the desktop About screen and third-party notices.

The projection uses world X east, world Y south, sector I at the top, with
[-1,270,000, 1,168,400) cm bounds from the
[reviewed sector frame](https://github.com/maurerk1993/dune-landsraad-companion/blob/main/docs/deep-desert-map.md).
We checked the spatial-key interpretation against
[published field observations](https://github.com/Red-Blink/dune-awakening-selfhost-docker/blob/main/console/api/data/large-spice-locations.json)
and a naturally occurring resource-field record at the predicted large site on
the supported build. These spatial keys describe places, not players. One
database ID is verified. For the other places the XY is corroborated but Z
is provisional: a single saved match at the candidate XY can identify a
different height. A missing saved record, at any height, is **unknown**.
Unreviewed builds and layouts must remain unsupported.

## How the radar interprets saved records

Exact and candidate field IDs use direct primary-key lookups. To check all
reviewed horizontal positions across heights, the radar also attempts a bounded
snapshot of `dune.resourcefield_state`. It walks the existing composite primary key in
order, reading at most 129 visible rows: 128 within budget and one sentinel.
The limit and ordering apply **before** any map, dimension, or horizontal
position filtering, so a row for another map cannot hide a row beyond the cap.
This can read the entire resource ledger when it is small; it does not
complete an unbounded read on a larger server.

The snapshot and exact lookups share one `REPEATABLE READ`, read-only
transaction, with the existing 5-second statement and 1-second lock timeouts.
The snapshot returns occupancy only for candidate positions in the selected
Deep Desert instance. For a unique horizontal match it can also return the
actual field ID, game-clock token, and remaining quantity from the same bounded
walk. A different height is eligible for the same current-cycle and balance
transition checks as an exact match. A conflicting match stays unknown.

The ledger is persisted field data, not the live game process's scheduler.
Even a complete snapshot cannot rule out an unsaved blow. A saved zero balance
is treated as inactive only on the refresh that sees a previously confirmed
event deplete with its token unchanged; an old zero or missing record does not
prove the pit is still inactive. The shipped persistence upsert can update
quantity without updating the original clock token. Do not infer an active
field or a countdown from the configured cap, missing rows, or public timing
estimates. No passive activation signal has been verified from the default
game logs or shared map-marker records.

If the sentinel is reached, the snapshot supplies no evidence of absence.
Candidate-only sites without positive evidence stay unknown. The radar
backs off the snapshot check for 15 minutes after reaching the cap; exact
lookups can still confirm activity. Errors and timeouts never prove
inactivity.

## Large-sized records outside the atlas

For build `2196818-0-shipping`, the baked Small, Medium and Large capacities
are 5,000, 150,000, and 2,500,000 field units respectively. These are saved
resource units, not inventory yield or a field-type column. A heavily mined
Large can fall below the Medium maximum. Do not apply these thresholds to
other builds automatically.

The same complete capped snapshot can surface saved records with more than
150,000 and at most 2,500,000 units outside the atlas's horizontal keys in
the selected Deep Desert instance. Exclude ambiguous heights; return at
most eight possibilities, and suppress the candidates if a ninth qualifies.
A record also needs independent evidence that its saved game-clock token is
from the current rotation. Do not read more data or guess when the clock or
snapshot is incomplete.

The low 20 bits repeat every 1,048,576 cm. Report every in-bounds sector
consistent with both the low bits and the separate sign, rather than using
a packed key as a unique position. Off-atlas results are **not confirmed
in-game** and do not create map pins, alter the active count, or persist
beyond the current reading.
Verify a candidate in-game and corroborate its build, layout and position
before using it to amend the bundled atlas. Do not ship live observations as
atlas data without that verification.

## Ordinary sandstorm timer

The desktop can show the elapsed time since the most recent ordinary
Deep Desert sandstorm **start** it observed. Its source is the normal
`LogSandStorm` actor BeginPlay event, not an auto-spawn request, a player
warning, a Coriolis event, or a storm end. The collector matches the ready
Deep Desert partition and dimension, validates the clock and observation
window, and samples only the tail of that running partition's existing log.
Only the validated time is returned to the desktop. No raw log, player data,
database change, extra polling service, or logging override is required.
Funcom's log formatter can put multiple bracketed numeric tags after the UTC
timestamp. Accept those tags without relaxing the exact start event, map, or
instance checks. The UI distinguishes an unavailable storm log from a
successful sample without a verified start. Neither means no storm occurred.

The packaged Deep Desert sandbox settings for build `2196818-0-shipping`
sample a 55–65 minute delay, with a Coriolis blackout guard. This interval is
not a reliable countdown from the last observed start. The precise next UTC
schedule and start/end coordinates are logged at **Verbose** level in that
build. Both are evaluated only with synthetic offline fixtures
(`app/tests/sandstorm-forecast-offline.test.mjs`); neither is collected or
displayed in production. A route requires checking the signed world
coordinates and sweep orientation against the in-game marker. A future
countdown would require a fresh explicit server schedule, not an estimate
from the configured range. Do not enable verbose production logging without
separate approval.

For a local regression of the actual SQL, run
`python -B scripts/tests/spice_radar_ledger_postgres.py --compare-v0.11.0`.
This optional fixture uses an already-cached PostgreSQL image on a local Docker
engine with networking disabled. It never connects to the VM.

## Confirming an existing candidate ID

Do this as a manual, read-only check when a large blow is naturally active.
Start with the healthy battlegroup, exact game build, selected startup layout,
and ready Deep Desert instance. Do not force a blow or change game settings.

- Look up only the small set of current-layout candidate keys, using
  `dune.resourcefield_state`'s existing `(field_id, map, dimension_index)`
  index. Review with plain `EXPLAIN` first; use the audited read-only transaction
  and the existing 5-second statement and 1-second lock limits. Do not use
  an unrestricted height/coordinate scan, logs from other maps, or player data.
- A hit is evidence only if it matches the reviewed **large** site in the
  current build and cycle. Corroborate the tier and exact position with an
  independent observation or authorized source; a similar-looking decimal key
  or a large resource balance alone is not ground truth. A miss does not
  validate the candidate, and an archived candidate from another build does
  not count as an exact observation.
- After review, set `verifiedFieldId` to the complete decimal string. If the
  observed height differs from the provisional one, also set
  `verifiedHeightCm`; keep the independently sourced horizontal coordinates
  as they were. Mark a repeated site in another layout only when the exact
  build, unwrapped location and large spawner are independently corroborated.
  Rebuild the atlas and verify the exact-key and bounded fallback paths with a local
  fixture. Do not publish live activity, server identifiers, or raw logs.

## Adding a layout

1. Obtain a complete, authorized, offline set of **enabled large spawners** for
   the exact game build/layout, with final world coordinates and map bounds.
   Resolve placement transforms first. Do not use unfiltered map markers,
   depletion amounts, public weekly-map dates, or an earlier game version as the
   sole source. Do not mine/read the production archive, request player records,
   or assume that a map project's code license grants redistribution of its data.
2. Add its facts to `scripts/data/spice-radar-reviewed-sites.json`, following the
   existing entry. XYZ are integer centimetres. The independent sector check
   guards axis reversals and off-by-one errors. Mark a `verifiedFieldId` only when
   supported by exact key/position evidence on that build. Otherwise the packed
   position is a candidate. The compiler rejects collisions, including edge-wrap
   aliases. Do **not** derive the map pin from a packed ID alone: different
   same-sign coordinates can encode to the same key.
3. Leave `activityModel` absent unless the build's read-only field evidence and
   cycle/clock interpretation have been verified independently. A timer field is
   not necessarily Unix time. Do not promote a row just because its remaining
   spice exceeds a heuristic threshold.
4. Print the proposed atlas with `python scripts/build-spice-radar-atlas.py`;
   update `crates/dune-manager-core/data/spice-radar-layouts.json` with the reviewed
   result. Test with `python scripts/build-spice-radar-atlas.py --check` and
   `python -m unittest discover -s scripts/tests -p test_spice_radar_atlas.py`.
   The compiler never accesses the network, opens game files, or writes the atlas.
5. Before enabling or releasing support, verify a naturally occurring large
   event and test rollover to a different or unknown rotation. Keep evidence
   private and only publish reusable, sanitized build-level facts. There is no
   migration, daemon installation, farm change or live gameplay action.
