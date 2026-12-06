# House Scrip grants

**Admin → Progression → House Script** adds Landsraad House Scrip to a single
character's wallet. House Scrip is not an inventory item, Solari, CHOAM Credits,
or a Landsraad contribution. The desktop and the management service must both
support this feature.

## Operator flow

1. Have the recipient fully log off and remain offline until the grant
   completes. Allow at least two minutes after their last activity and let any
   game logout or reconnect grace periods finish.
2. Select the exact character and review their wallet balance. Enter a whole
   amount from 1 to 1,000,000 and type `GRANT HOUSE SCRIP`.
3. Confirm that the manager reports the expected new balance before asking the
   player to log back in. If the outcome is unclear, recheck the balance rather
   than repeating the grant. No request is automatically retried.

## Read-only production evidence and write boundary

The feature was researched using catalog metadata only, without invoking a
game routine or reading any player's balance. On the reviewed dedicated
server build, the wallet is keyed by controller actor and typed currency;
`dune.virtualwallettype.HouseCredit` is the House Scrip wallet.
The existing Funcom routine
`dune.adjust_player_virtual_currency_balance(bigint, dune.virtualwallettype, bigint)`
returns the applied delta, not the resulting balance.

The only game-data mutation in this feature is the parameterized call in
`crates/dune-server-service/src/postgres/house_scrip.rs` after explicit
confirmation. The service checks the audited routine body and signature, then
revalidates the selected character, controller, offline status, logout grace,
and displayed balance. It uses a short, bounded transaction with a lock on
the character and (when present) the wallet row. It commits only after the
routine's applied delta and an independent balance read match the expected
result. A schema mismatch, invalid target, stale balance, or verification error
fails closed. The database checks are not an interlock for every game-side
login/cache step; the operator must keep the character logged out.

The manager does not write directly to the wallet table, modify Funcom files,
change server configuration, or add game schema objects. There is no manual
SQL to run. After updating the desktop, update the management service once
through the dashboard; no battlegroup restart is required.

## Future game patches

Do not enable an unknown wallet routine by relaxing the fingerprint check.
Review its definition and identity/online-state contracts using bounded
read-only metadata queries. Rehearse the native routine and bad paths on a
disposable PostgreSQL fixture before release. No live grant is necessary.

The optional `python -B scripts/tests/house_scrip_postgres.py` fixture uses a
cached local PostgreSQL container and synthetic characters. Its
`--vendor-definition` option accepts the separately reviewed routine in an
ignored local file; do not commit the vendor routine, server profile, credentials,
player records, or balance evidence.
