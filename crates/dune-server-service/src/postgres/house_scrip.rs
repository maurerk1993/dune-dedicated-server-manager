//! Guarded House Scrip credits through the existing Funcom wallet routine.
//! Only the audited body/signature is enabled. No raw writes to game tables.

use chrono::Utc;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use tokio_postgres::{Client, Row, Transaction};

pub const MAX_GRANT: i64 = 1_000_000;
const CONFIRMATION: &str = "GRANT HOUSE SCRIP";
// Fingerprint of pg_proc.prosrc on the audited game build.
const AUDITED_BODY_MD5: &str = "06fba72c26a1fc276134adc44a14cb8c";
const TX_SETTINGS: &str = "
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '1s';
SET LOCAL idle_in_transaction_session_timeout = '5s';
SET LOCAL search_path = pg_catalog, dune, pg_temp;
SET LOCAL row_security = off;
";
const ROUTINE_CAPABILITY: &str = "
SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
    WHERE p.oid = pg_catalog.to_regprocedure(
        'dune.adjust_player_virtual_currency_balance(bigint,dune.virtualwallettype,bigint)'
    )
      AND p.prokind = 'f'
      AND p.prorettype = 'pg_catalog.int8'::pg_catalog.regtype
      AND NOT p.proretset
      AND p.provolatile = 'v'
      AND NOT p.prosecdef
      AND p.proconfig IS NULL
      AND l.lanname = 'plpgsql'
      AND pg_catalog.md5(p.prosrc) = $1
) AND EXISTS (
    SELECT 1
    FROM pg_catalog.pg_enum
    WHERE enumtypid = pg_catalog.to_regtype('dune.virtualwallettype')
      AND enumlabel = 'HouseCredit'
)";
const WALLET_CAPABILITY: &str = "
SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS w
    WHERE w.oid = pg_catalog.to_regclass('dune.player_virtual_currency_balances')
      AND w.relkind = 'r'
      AND NOT w.relhassubclass AND NOT w.relrowsecurity AND NOT w.relforcerowsecurity
      AND NOT EXISTS (
          SELECT 1 FROM pg_catalog.pg_trigger AS t
          WHERE t.tgrelid = w.oid AND NOT t.tgisinternal AND t.tgenabled <> 'D'
      )
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_rewrite AS rw WHERE rw.ev_class = w.oid)
      AND NOT EXISTS (
          SELECT 1 FROM pg_catalog.pg_constraint AS c
          WHERE c.conrelid = w.oid AND c.contype NOT IN ('p','f','n')
      )
      AND 3 = (
          SELECT count(*) FROM pg_catalog.pg_attribute AS a
          WHERE a.attrelid = w.oid AND a.attnum > 0 AND NOT a.attisdropped
            AND NOT a.atthasdef AND a.attgenerated = '' AND a.attidentity = ''
            AND (
                (a.attname IN ('player_controller_id', 'balance')
                    AND a.atttypid = 'pg_catalog.int8'::pg_catalog.regtype)
                OR (a.attname = 'currency_id'
                    AND a.atttypid = pg_catalog.to_regtype('dune.virtualwallettype'))
            )
      )
      AND 3 = (
          SELECT count(*) FROM pg_catalog.pg_attribute AS a
          WHERE a.attrelid = w.oid AND a.attnum > 0 AND NOT a.attisdropped
      )
      AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_index AS i
          WHERE i.indrelid = w.oid AND i.indisprimary AND i.indisvalid AND i.indisready
            AND i.indnkeyatts = 2
            AND pg_catalog.pg_get_indexdef(i.indexrelid, 1, true) = 'player_controller_id'
            AND pg_catalog.pg_get_indexdef(i.indexrelid, 2, true) = 'currency_id'
      )
)";
const TARGET_INDEX_CAPABILITY: &str = "
WITH needed (relation, column_name, needs_primary) AS (
    VALUES
        ('dune.encrypted_player_state', 'id', true),
        ('dune.encrypted_player_state', 'player_controller_id', false),
        ('dune.actors', 'id', true)
)
SELECT NOT EXISTS (
    SELECT 1 FROM needed AS key
    WHERE NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class AS tab
        JOIN pg_catalog.pg_index AS i ON i.indrelid = tab.oid
        JOIN pg_catalog.pg_class AS idx ON idx.oid = i.indexrelid
        JOIN pg_catalog.pg_am AS am ON am.oid = idx.relam
        WHERE tab.oid = pg_catalog.to_regclass(key.relation)
          AND tab.relkind = 'r'
          AND NOT tab.relhassubclass AND NOT tab.relrowsecurity AND NOT tab.relforcerowsecurity
          AND i.indisvalid AND i.indisready AND i.indislive AND i.indpred IS NULL
          AND i.indnkeyatts = 1 AND (NOT key.needs_primary OR i.indisprimary)
          AND am.amname = 'btree'
          AND pg_catalog.pg_get_indexdef(i.indexrelid, 1, true) = key.column_name
    )
)";
const CHARACTER_LOCK: &str = "
SELECT 1
FROM dune.encrypted_player_state
WHERE id = $1::bigint
FOR UPDATE";
const CHARACTER: &str = "
SELECT
    COALESCE(dune.decrypt_user_data(e.encrypted_character_name), ''),
    e.player_controller_id,
    e.online_status::text,
    COALESCE(
        e.last_avatar_activity <= statement_timestamp() - interval '2 minutes'
        AND (e.last_login_time IS NULL
             OR e.last_login_time <= statement_timestamp() - interval '2 minutes')
        AND (e.reconnect_grace_period_end IS NULL
             OR e.reconnect_grace_period_end <= statement_timestamp() AT TIME ZONE 'UTC')
        AND (e.logoff_persistence_end_time IS NULL
             OR e.logoff_persistence_end_time <= statement_timestamp() AT TIME ZONE 'UTC'),
        false
    ),
    COALESCE(a.state::text = 'Default' AND
        (a.owner_account_id IS NULL OR a.owner_account_id = e.account_id), false)
        AND NOT EXISTS (
            SELECT 1
            FROM dune.encrypted_player_state AS other
            WHERE other.player_controller_id = e.player_controller_id
              AND other.id <> e.id AND other.character_state::text = 'Active'
        )
FROM dune.encrypted_player_state AS e
LEFT JOIN dune.actors AS a ON a.id = e.player_controller_id
WHERE e.id = $1::bigint AND e.character_state::text = 'Active'";
const READ_BALANCE: &str = "
SELECT balance FROM dune.player_virtual_currency_balances
WHERE player_controller_id = $1::bigint AND currency_id = 'HouseCredit'::dune.virtualwallettype";
const LOCK_BALANCE: &str = "
SELECT balance FROM dune.player_virtual_currency_balances
WHERE player_controller_id = $1::bigint AND currency_id = 'HouseCredit'::dune.virtualwallettype
FOR UPDATE";
const CREDIT: &str = "
SELECT dune.adjust_player_virtual_currency_balance(
    $1::bigint, 'HouseCredit'::dune.virtualwallettype, $2::bigint
)";

#[derive(Debug, Error)]
pub enum ScripError {
    #[error("{0}")]
    BadRequest(&'static str),
    #[error("The selected active character no longer exists. Search again.")]
    NotFound,
    #[error("{0}")]
    Conflict(&'static str),
    #[error("This game database's House Scrip routine is not verified. No grant was sent.")]
    Unsupported,
    #[error("House Scrip data could not be verified. Check server health and refresh before trying again.")]
    Database(#[from] tokio_postgres::Error),
    #[error("House Scrip could not connect to the game database. No grant was sent.")]
    Connection,
    #[error("The grant's commit could not be confirmed. Reload the balance before retrying.")]
    UncertainCommit,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GrantRequest {
    pub character_id: String,
    pub controller_id: String,
    pub expected_balance: String,
    pub amount: i64,
    pub confirm: String,
}

#[derive(Debug, Clone, Copy)]
pub struct GrantInput {
    character_id: i64,
    controller_id: i64,
    expected_balance: i64,
    amount: i64,
}

pub fn parse_character_id(text: &str) -> Result<i64, ScripError> {
    positive_id(text).ok_or(ScripError::BadRequest("Select a valid exact character."))
}

fn read_decimal(text: &str) -> Option<i64> {
    if text.is_empty() || text.len() > 19 || !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let n: i64 = text.parse().ok()?;
    (n.to_string() == text).then_some(n)
}

fn positive_id(text: &str) -> Option<i64> {
    read_decimal(text).filter(|&id| id > 0)
}

impl TryFrom<GrantRequest> for GrantInput {
    type Error = ScripError;

    fn try_from(req: GrantRequest) -> Result<Self, Self::Error> {
        if req.confirm != CONFIRMATION {
            return Err(ScripError::BadRequest("Type GRANT HOUSE SCRIP to confirm."));
        }
        if !(1..=MAX_GRANT).contains(&req.amount) {
            return Err(ScripError::BadRequest(
                "Amount must be a whole number from 1 to 1,000,000.",
            ));
        }
        Ok(Self {
            character_id: parse_character_id(&req.character_id)?,
            controller_id: positive_id(&req.controller_id).ok_or(ScripError::BadRequest(
                "Refresh the selected character before granting.",
            ))?,
            expected_balance: read_decimal(&req.expected_balance).ok_or(ScripError::BadRequest(
                "Refresh the House Scrip balance before granting.",
            ))?,
            amount: req.amount,
        })
    }
}

impl GrantInput {
    pub fn amount(self) -> i64 {
        self.amount
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScripPreview {
    pub character_id: String,
    pub controller_id: Option<String>,
    pub player_name: String,
    pub balance: Option<String>,
    pub eligible: bool,
    pub reason: Option<&'static str>,
    pub checked_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrantResponse {
    pub character_id: String,
    pub controller_id: String,
    pub player_name: String,
    pub previous_balance: String,
    pub balance: String,
    pub amount: i64,
}

struct Character {
    name: String,
    controller: Option<i64>,
    explicitly_offline: bool,
    logout_finished: bool,
    unique_controller: bool,
}

impl Character {
    fn parse(row: Row) -> Result<Self, tokio_postgres::Error> {
        Ok(Self {
            name: row.try_get(0)?,
            controller: row.try_get(1)?,
            explicitly_offline: row.try_get::<_, String>(2)? == "Offline",
            logout_finished: row.try_get(3)?,
            unique_controller: row.try_get(4)?,
        })
    }

    fn controller(&self) -> Result<i64, &'static str> {
        if !self.explicitly_offline {
            return Err("The player must fully log off and stay offline during the grant.");
        }
        if !self.logout_finished {
            return Err("The character has recent activity or is still logging out. Wait at least two minutes and refresh.");
        }
        if !self.unique_controller || self.name.trim().is_empty() {
            return Err("The selected character's wallet could not be safely identified.");
        }
        self.controller
            .filter(|&id| id > 0)
            .ok_or("The selected character has no valid wallet controller.")
    }
}

async fn verify_routine(tx: &Transaction<'_>, expected_hash: &str) -> Result<(), ScripError> {
    tx.batch_execute(TX_SETTINGS).await?;
    if !tx
        .query_one(ROUTINE_CAPABILITY, &[&expected_hash])
        .await?
        .try_get::<_, bool>(0)?
    {
        return Err(ScripError::Unsupported);
    }
    if !tx
        .query_one(WALLET_CAPABILITY, &[])
        .await?
        .try_get::<_, bool>(0)?
    {
        return Err(ScripError::Unsupported);
    }
    if !tx
        .query_one(TARGET_INDEX_CAPABILITY, &[])
        .await?
        .try_get::<_, bool>(0)?
    {
        return Err(ScripError::Unsupported);
    }
    // Avoid choosing a whole-player scan just because a world is currently
    // small. The metadata guards above prove the direct lookup paths exist.
    tx.batch_execute("SET LOCAL enable_seqscan = off;").await?;
    Ok(())
}

async fn read_character(tx: &Transaction<'_>, id: i64) -> Result<Character, ScripError> {
    let row = tx
        .query_opt(CHARACTER, &[&id])
        .await?
        .ok_or(ScripError::NotFound)?;
    Ok(Character::parse(row)?)
}

async fn wallet(
    tx: &Transaction<'_>,
    controller: i64,
    locking: bool,
) -> Result<Option<i64>, ScripError> {
    let sql = if locking { LOCK_BALANCE } else { READ_BALANCE };
    Ok(tx
        .query_opt(sql, &[&controller])
        .await?
        .map(|row| row.try_get(0))
        .transpose()?)
}

pub async fn inspect(
    pg: &super::PgClient,
    namespace: &str,
    character_id: i64,
) -> Result<ScripPreview, ScripError> {
    let mut connection = pg
        .dedicated_client(namespace)
        .await
        .map_err(|_| ScripError::Connection)?;
    inspect_with_client(connection.client_mut(), character_id, AUDITED_BODY_MD5).await
}

async fn inspect_with_client(
    client: &mut Client,
    character_id: i64,
    expected_hash: &str,
) -> Result<ScripPreview, ScripError> {
    let tx = client.build_transaction().read_only(true).start().await?;
    verify_routine(&tx, expected_hash).await?;
    let character = read_character(&tx, character_id).await?;
    let (controller_id, balance, reason) = match character.controller() {
        Err(reason) => (None, None, Some(reason)),
        Ok(controller) => {
            let raw = wallet(&tx, controller, false).await?.unwrap_or(0);
            if raw < 0 {
                (
                    None,
                    None,
                    Some("The wallet has a negative balance. No grant can be made safely."),
                )
            } else {
                (Some(controller.to_string()), Some(raw.to_string()), None)
            }
        }
    };
    tx.commit().await?;
    Ok(ScripPreview {
        character_id: character_id.to_string(),
        controller_id,
        player_name: character.name,
        balance,
        eligible: reason.is_none(),
        reason,
        checked_at: Utc::now().to_rfc3339(),
    })
}

pub async fn grant(
    pg: &super::PgClient,
    namespace: &str,
    req: GrantInput,
) -> Result<GrantResponse, ScripError> {
    let mut connection = pg
        .dedicated_client(namespace)
        .await
        .map_err(|_| ScripError::Connection)?;
    grant_with_client(connection.client_mut(), req, AUDITED_BODY_MD5).await
}

async fn grant_with_client(
    client: &mut Client,
    req: GrantInput,
    expected_hash: &str,
) -> Result<GrantResponse, ScripError> {
    let tx = client.transaction().await?;
    verify_routine(&tx, expected_hash).await?;
    // Serialize against other grants and DB updates to this exact character.
    // The operator must still keep the player offline through completion;
    // a row lock cannot prove when a game server internally loaded a wallet.
    if tx
        .query_opt(CHARACTER_LOCK, &[&req.character_id])
        .await?
        .is_none()
    {
        return Err(ScripError::NotFound);
    }
    let character = read_character(&tx, req.character_id).await?;
    let controller = character.controller().map_err(ScripError::Conflict)?;
    if controller != req.controller_id {
        return Err(ScripError::Conflict(
            "The selected character's wallet changed. Refresh and confirm again.",
        ));
    }
    let before = wallet(&tx, controller, true).await?.unwrap_or(0);
    if before < 0 || before != req.expected_balance {
        return Err(ScripError::Conflict(
            "The balance is no longer the confirmed nonnegative value. Refresh and confirm again.",
        ));
    }
    let after = before.checked_add(req.amount).ok_or(ScripError::Conflict(
        "This grant would exceed the supported wallet balance.",
    ))?;
    let applied: i64 = tx
        .query_one(CREDIT, &[&controller, &req.amount])
        .await?
        .try_get(0)?;
    if applied != req.amount || wallet(&tx, controller, false).await? != Some(after) {
        // Explicit rollback on mismatched evidence; dropping the transaction
        // also rolls back on any other pre-commit error.
        tx.rollback().await?;
        return Err(ScripError::Conflict(
            "The game did not apply the exact grant. The change was rolled back.",
        ));
    }
    tx.commit().await.map_err(|_| ScripError::UncertainCommit)?;
    Ok(GrantResponse {
        character_id: req.character_id.to_string(),
        controller_id: controller.to_string(),
        player_name: character.name,
        previous_balance: before.to_string(),
        balance: after.to_string(),
        amount: req.amount,
    })
}

#[cfg(test)]
#[path = "house_scrip_fixture.rs"]
mod fixture;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_ids_and_balances_are_not_float_coerced() {
        assert_eq!(
            read_decimal("9007199254740993"),
            Some(9_007_199_254_740_993)
        );
        assert_eq!(read_decimal("9223372036854775807"), Some(i64::MAX));
        assert_eq!(read_decimal("0"), Some(0));
        assert_eq!(positive_id("0"), None);
        for value in [
            "",
            "-1",
            "+1",
            " 1",
            "1 ",
            "1.0",
            "01",
            "1e3",
            "9223372036854775808",
        ] {
            assert_eq!(read_decimal(value), None, "{value}");
        }
    }

    #[test]
    fn one_bounded_positive_grant_requires_typed_confirmation() {
        let request = |amount, confirm: &str| GrantRequest {
            character_id: "9007199254740993".into(),
            controller_id: "9007199254740994".into(),
            expected_balance: "0".into(),
            amount,
            confirm: confirm.into(),
        };
        assert!(GrantInput::try_from(request(1, CONFIRMATION)).is_ok());
        assert!(GrantInput::try_from(request(MAX_GRANT, CONFIRMATION)).is_ok());
        for amount in [i64::MIN, -1, 0, MAX_GRANT + 1, i64::MAX] {
            assert!(GrantInput::try_from(request(amount, CONFIRMATION)).is_err());
        }
        assert!(GrantInput::try_from(request(1, "grant house scrip")).is_err());
        assert!(serde_json::from_value::<GrantRequest>(serde_json::json!({
            "characterId":"1","controllerId":"2","expectedBalance":"0","amount":1.5,"confirm":CONFIRMATION
        })).is_err());
        assert!(serde_json::from_value::<GrantRequest>(serde_json::json!({
            "characterId":"1","controllerId":"2","expectedBalance":"0","amount":1,"confirm":CONFIRMATION,"currency":"Solaris"
        })).is_err());
    }
}
