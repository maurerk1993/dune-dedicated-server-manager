# Spice Radar (archived)

The desktop tab, its Tauri command, and the bundled large-spice atlas were
removed in v0.14.0. The last implementation was
[v0.13.2](https://github.com/maurerk1993/dune-dedicated-server-manager/tree/v0.13.2),
including the [atlas maintenance and calibration notes](https://github.com/maurerk1993/dune-dedicated-server-manager/blob/v0.13.2/docs/spice-radar-atlas.md).
Use that tag as research, not as a collector to re-enable unchanged. For example:

```text
git show v0.13.2:docs/spice-radar-atlas.md
git show v0.13.2:app/src-tauri/src/commands/spice_radar/mod.rs
git show v0.13.2:app/src-tauri/src/commands/spice_radar/fields.sql
```

## What worked

- The tab selected the ready Deep Desert instance and read its build, layout,
  and UTC rotation boundaries from a capped startup log read. It used the atlas
  for that exact build and layout; it did not infer a rotation from the calendar.
  Build `2196818-0-shipping` had 57 Large ringmouth sites across 12 layouts.
- The v0.13.2 atlas used the native coordinate key: low 20 coordinate bits plus
  an independent sign bit in each 21-bit lane. A key can have multiple in-bounds
  aliases; the reviewed world position supplies the pin. This fixed the Layout
  06 I5 match. See the generator and I5 tests in the tag for synthetic fixtures.
- The collector looked up known IDs by the game database's existing primary
  key and checked other heights with a strictly capped 129-row walk (128 plus
  a sentinel). These were read-only transactions with short timeouts. It showed
  activity from proven current-cycle saved evidence or fresh balance changes
  in the same scope, and kept absent or ambiguous records unknown. There was
  no app-owned database migration, write, or service to remove from the VM.
- The last-sandstorm timer used the normal, exact Deep Desert
  `LogSandStorm` BeginPlay event from a bounded log tail. The v0.13.1 parser fix
  handled consecutive numeric tags before the category. Sweep direction and
  the next-storm countdown were tested only against offline synthetic logs;
  they never ran in production.

## Why it was retired

The verified site ID could find a real saved field while the tab still showed
Unknown. Funcom's ledger can contain a field during activation, after a
successful harvest, or while a save or delete is pending; it is not the live
actor list. Its spawn token measures farm uptime, and updates to the balance
can retain the old token. Cumulative downtime alone cannot place that token
precisely relative to a wipe. A normal restart attempts to restore saved
amounts, but the new process can reject a row. A verified Coriolis cleanup
can help date saved records; it still does not confirm which plume is visible.

The game's live phase drives its in-game marker. Stock logs sampled during a
natural blow contained field warnings, not a reliable successful activation
event. No supported passive per-pit phase feed was verified. A player does not
need to be nearby for the normal activation path once the map is running;
the Grandfather Worm's player and harvest checks are separate.

## Before revisiting

Find a supported read-only source of field ID, current phase and instance
identity. Verify a natural bloom, depletion, normal restart and weekly
rollover on a separate test world before calling it live. Keep production
probes bounded and read-only; do not enable logging, issue gameplay commands,
or change Funcom files to fill a gap in the signal. Preserve the original
[survey attribution](../THIRD_PARTY_NOTICES.md#spice-radar-community-observations-historical)
if reusing the atlas.
