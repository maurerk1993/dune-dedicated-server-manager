//! Opt-in real PostgreSQL fixture. The launcher creates a new network-none
//! container and supplies a fresh identity to guard every test connection.

use super::*;
use std::{
    pin::Pin,
    process::Stdio,
    task::{Context, Poll},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncWrite, ReadBuf},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};
use tokio_postgres::{Config, NoTls};

struct FixtureStream {
    stdin: ChildStdin,
    stdout: ChildStdout,
    _child: Child,
}

impl AsyncRead for FixtureStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        ctx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stdout).poll_read(ctx, buf)
    }
}

impl AsyncWrite for FixtureStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        ctx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.stdin).poll_write(ctx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, ctx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stdin).poll_flush(ctx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, ctx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stdin).poll_shutdown(ctx)
    }
}

struct Fixture {
    nonce: String,
    endpoint: String,
    container: String,
    hash: String,
}

fn local_endpoint(endpoint: &str) -> bool {
    let simple = |part: &str| {
        !part.is_empty()
            && !matches!(part, "." | "..")
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    };
    endpoint
        .strip_prefix("npipe:////./pipe/")
        .is_some_and(simple)
        || endpoint
            .strip_prefix("unix:///")
            .is_some_and(|path| path.split('/').all(simple))
}

impl Fixture {
    fn new() -> Self {
        assert_eq!(std::env::var("DUNE_SCRIP_FIXTURE").as_deref(), Ok("1"));
        let nonce =
            std::env::var("DUNE_SCRIP_FIXTURE_NONCE").expect("Expected isolated fixture identity");
        let endpoint =
            std::env::var("DUNE_SCRIP_FIXTURE_ENDPOINT").expect("Expected local fixture socket");
        let hash =
            std::env::var("DUNE_SCRIP_FIXTURE_HASH").expect("Expected reviewed fixture hash");
        for token in [&nonce, &hash] {
            assert!(token.len() == 32 && token.bytes().all(|b| b.is_ascii_hexdigit()));
        }
        assert!(local_endpoint(&endpoint), "Remote Docker is not allowed");
        let container = format!("house-scrip-sql-fixture-{nonce}");
        Self {
            nonce,
            endpoint,
            container,
            hash,
        }
    }

    fn docker(&self) -> Command {
        let mut cmd = Command::new("docker");
        cmd.args(["--host", &self.endpoint]).kill_on_drop(true);
        for key in [
            "DOCKER_HOST",
            "DOCKER_CONTEXT",
            "DOCKER_TLS",
            "DOCKER_TLS_VERIFY",
            "DOCKER_CERT_PATH",
        ] {
            cmd.env_remove(key);
        }
        cmd
    }

    async fn connect(&self) -> Client {
        let identity = timeout(
            Duration::from_secs(10),
            self.docker().args([
                "inspect", "--format",
                r#"{{.HostConfig.NetworkMode}}|{{index .Config.Labels "dev.dune.house-scrip.fixture"}}"#,
                &self.container,
            ]).output(),
        ).await.expect("Docker inspection timed out").expect("Docker inspection failed");
        assert!(
            identity.status.success(),
            "Could not identify the local PostgreSQL fixture"
        );
        assert_eq!(
            String::from_utf8(identity.stdout).unwrap().trim(),
            format!("none|{}", self.nonce),
            "Would not connect: fixture identity or networking did not match"
        );
        let mut child = self
            .docker()
            .args(["exec", "-i", &self.container, "nc", "127.0.0.1", "5432"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("Could not open the isolated fixture's stdio connection");
        let wire = FixtureStream {
            stdin: child.stdin.take().unwrap(),
            stdout: child.stdout.take().unwrap(),
            _child: child,
        };
        let mut config = Config::new();
        config.user("postgres").dbname("dune_scrip_fixture");
        let (client, session) = timeout(Duration::from_secs(10), config.connect_raw(wire, NoTls))
            .await
            .expect("Fixture connection timed out")
            .expect("Fixture connection failed");
        tokio::spawn(async move {
            let _ = session.await;
        });
        let row = client
            .query_one("SELECT nonce FROM house_scrip_test.proof", &[])
            .await
            .expect("Database missing isolated fixture proof");
        assert_eq!(row.get::<_, String>(0), self.nonce);
        client
    }
}

const CHARACTER_ID: i64 = 9_007_199_254_740_993;
const CONTROLLER_ID: i64 = 9_007_199_254_741_011;
const SAME_ACCOUNT_CHARACTER: i64 = CHARACTER_ID + 2;
const SAME_ACCOUNT_CONTROLLER: i64 = CONTROLLER_ID + 2;

async fn seed(client: &Client) {
    for (id, controller, name, status) in [
        (CHARACTER_ID, CONTROLLER_ID, "Fixture primary", "Offline"),
        (
            SAME_ACCOUNT_CHARACTER,
            SAME_ACCOUNT_CONTROLLER,
            "Fixture secondary",
            "Offline",
        ),
        (3, 103, "Fixture online", "Online"),
        (4, 104, "Fixture signing out", "LoggingOut"),
        (5, 105, "Fixture grace", "Offline"),
        (6, 106, "Fixture negative", "Offline"),
        (7, 107, "Fixture cap", "Offline"),
        (8, 108, "Fixture recent", "Offline"),
        (9, 109, "Fixture traveling", "Offline"),
        (10, 110, "Fixture ambiguous one", "Offline"),
        (11, 110, "Fixture ambiguous two", "Offline"),
        (12, 112, "Fixture missing last activity", "Offline"),
    ] {
        client.execute("INSERT INTO dune.actors (id,owner_account_id,class) VALUES ($1,1,'FixtureController') ON CONFLICT DO NOTHING", &[&controller]).await.unwrap();
        client.execute(
            "INSERT INTO dune.encrypted_player_state (id,account_id,encrypted_character_name,player_controller_id,online_status,last_avatar_activity,last_login_time) VALUES ($1,1,pg_catalog.convert_to($2,'UTF8'),$3,$4::text::dune.playerconnectionstatus,now()-interval '1 hour',now()-interval '1 hour')",
            &[&id, &name, &controller, &status],
        ).await.unwrap();
        // The two exact characters share an account. The sibling has a newer
        // login timestamp to catch any accidental fallback to account identity.
    }
    client.batch_execute("
        UPDATE dune.encrypted_player_state SET last_login_time = now() - interval '10 minutes'
          WHERE id = 9007199254740995;
        UPDATE dune.encrypted_player_state SET logoff_persistence_end_time = now() AT TIME ZONE 'UTC' + interval '5 minutes'
          WHERE id = 5;
        UPDATE dune.encrypted_player_state SET last_avatar_activity = now() - interval '30 seconds' WHERE id = 8;
        UPDATE dune.encrypted_player_state SET last_avatar_activity = NULL WHERE id = 12;
        UPDATE dune.actors SET state = 'Travel' WHERE id = 109;
        INSERT INTO dune.player_virtual_currency_balances VALUES
            (9007199254741011, 'Solaris', 19),
            (9007199254741013, 'HouseCredit', 375),
            (106, 'HouseCredit', -50),
            (107, 'HouseCredit', 9223372036854775807);
    ").await.unwrap();
}

async fn test_wallet(client: &Client, controller: i64, kind: &str) -> Option<i64> {
    client.query_opt(
        "SELECT balance FROM dune.player_virtual_currency_balances WHERE player_controller_id=$1 AND currency_id=$2::text::dune.virtualwallettype",
        &[&controller, &kind],
    ).await.unwrap().map(|r| r.get(0))
}

fn request(
    character_id: i64,
    controller_id: i64,
    expected_balance: i64,
    amount: i64,
) -> GrantInput {
    GrantInput::try_from(GrantRequest {
        character_id: character_id.to_string(),
        controller_id: controller_id.to_string(),
        expected_balance: expected_balance.to_string(),
        amount,
        confirm: CONFIRMATION.into(),
    })
    .unwrap()
}

#[tokio::test]
#[ignore = "explicit local PostgreSQL fixture; use scripts/tests/house_scrip_postgres.py"]
async fn isolated_house_scrip_grants() {
    let fixture = Fixture::new();
    let mut main = fixture.connect().await;
    let mut other = fixture.connect().await;
    let hash = &fixture.hash;
    seed(&main).await;
    let preview = inspect_with_client(&mut main, CHARACTER_ID, hash)
        .await
        .unwrap();
    assert!(preview.eligible);
    assert_eq!(preview.character_id, CHARACTER_ID.to_string());
    assert_eq!(preview.controller_id, Some(CONTROLLER_ID.to_string()));
    assert_eq!(preview.player_name, "Fixture primary");
    assert_eq!(preview.balance.as_deref(), Some("0"));

    let first = request(CHARACTER_ID, CONTROLLER_ID, 0, 123);
    assert!(matches!(
        grant_with_client(&mut main, first, "wrong routine fingerprint").await,
        Err(ScripError::Unsupported)
    ));
    assert!(matches!(
        grant_with_client(
            &mut main,
            request(CHARACTER_ID, SAME_ACCOUNT_CONTROLLER, 0, 123),
            hash
        )
        .await,
        Err(ScripError::Conflict(_))
    ));
    assert_eq!(test_wallet(&main, CONTROLLER_ID, "HouseCredit").await, None);

    let applied = grant_with_client(&mut main, first, hash).await.unwrap();
    assert_eq!(applied.character_id, CHARACTER_ID.to_string());
    assert_eq!(applied.controller_id, CONTROLLER_ID.to_string());
    assert_eq!(applied.player_name, "Fixture primary");
    assert_eq!(applied.previous_balance, "0");
    assert_eq!(applied.balance, "123");
    assert_eq!(applied.amount, 123);
    assert_eq!(
        test_wallet(&other, CONTROLLER_ID, "HouseCredit").await,
        Some(123)
    );
    assert_eq!(
        test_wallet(&other, CONTROLLER_ID, "Solaris").await,
        Some(19)
    );
    assert_eq!(
        test_wallet(&other, SAME_ACCOUNT_CONTROLLER, "HouseCredit").await,
        Some(375)
    );

    assert!(matches!(
        grant_with_client(&mut main, first, hash).await,
        Err(ScripError::Conflict(_))
    ));
    let next = request(CHARACTER_ID, CONTROLLER_ID, 123, 8);
    let (a, b) = tokio::join!(
        grant_with_client(&mut main, next, hash),
        grant_with_client(&mut other, next, hash)
    );
    match (a, b) {
        (Ok(result), Err(ScripError::Conflict(_))) | (Err(ScripError::Conflict(_)), Ok(result)) => {
            assert_eq!(result.balance, "131");
        }
        states => panic!(
            "Concurrent duplicate credits should yield one success and one conflict: {states:?}"
        ),
    }

    for (id, controller) in [
        (3, 103),
        (4, 104),
        (5, 105),
        (6, 106),
        (8, 108),
        (9, 109),
        (10, 110),
        (12, 112),
    ] {
        assert!(
            !inspect_with_client(&mut main, id, hash)
                .await
                .unwrap()
                .eligible,
            "{id}"
        );
        assert!(
            matches!(
                grant_with_client(&mut main, request(id, controller, 0, 1), hash).await,
                Err(ScripError::Conflict(_))
            ),
            "{id}"
        );
        assert_eq!(
            test_wallet(&other, controller, "HouseCredit").await,
            if id == 6 { Some(-50) } else { None },
            "{id}"
        );
    }
    assert!(matches!(
        grant_with_client(&mut main, request(7, 107, i64::MAX, 1), hash).await,
        Err(ScripError::Conflict(_))
    ));
    assert_eq!(
        test_wallet(&other, 107, "HouseCredit").await,
        Some(i64::MAX)
    );

    // A login which has already taken the character lock must be visible
    // to the grant's fresh offline check, even if the prior preview was valid.
    let login = other.transaction().await.unwrap();
    login
        .execute(
            "UPDATE dune.encrypted_player_state SET online_status = 'Online' WHERE id = $1",
            &[&CHARACTER_ID],
        )
        .await
        .unwrap();
    let (result, committed) = tokio::join!(
        grant_with_client(
            &mut main,
            request(CHARACTER_ID, CONTROLLER_ID, 131, 9),
            hash
        ),
        async {
            tokio::time::sleep(Duration::from_millis(100)).await;
            login.commit().await
        }
    );
    committed.unwrap();
    assert!(matches!(result, Err(ScripError::Conflict(_))));
    assert_eq!(
        test_wallet(&other, CONTROLLER_ID, "HouseCredit").await,
        Some(131)
    );
    other
        .execute(
            "UPDATE dune.encrypted_player_state SET online_status = 'Offline' WHERE id = $1",
            &[&CHARACTER_ID],
        )
        .await
        .unwrap();

    // A new wallet trigger must fail the capability check before any call.
    other
        .batch_execute(
            "
        CREATE FUNCTION house_scrip_test.skew_update() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'fixture trigger must never run';
        END
        $$;
        CREATE TRIGGER skew_update BEFORE UPDATE ON dune.player_virtual_currency_balances
            FOR EACH ROW EXECUTE FUNCTION house_scrip_test.skew_update();
    ",
        )
        .await
        .unwrap();
    assert!(matches!(
        grant_with_client(
            &mut main,
            request(CHARACTER_ID, CONTROLLER_ID, 131, 9),
            hash
        )
        .await,
        Err(ScripError::Unsupported)
    ));
    assert_eq!(
        test_wallet(&other, CONTROLLER_ID, "HouseCredit").await,
        Some(131)
    );

    // Exercise readback validation separately with an original fault double
    // accepted only by the private hash parameter in this test.
    other.batch_execute("
        DROP TRIGGER skew_update ON dune.player_virtual_currency_balances;
        DROP FUNCTION dune.adjust_player_virtual_currency_balance(bigint,dune.virtualwallettype,bigint);
        CREATE FUNCTION dune.adjust_player_virtual_currency_balance(
            target bigint, currency dune.virtualwallettype, increment_by bigint
        ) RETURNS bigint VOLATILE LANGUAGE plpgsql AS $$
        BEGIN
            UPDATE dune.player_virtual_currency_balances
               SET balance = balance + increment_by + 1
               WHERE player_controller_id = target AND currency_id = currency;
            RETURN increment_by;
        END
        $$;
    ").await.unwrap();
    let fault_hash: String = other.query_one("
        SELECT pg_catalog.md5(prosrc) FROM pg_catalog.pg_proc
        WHERE oid = 'dune.adjust_player_virtual_currency_balance(bigint,dune.virtualwallettype,bigint)'::regprocedure
    ", &[]).await.unwrap().get(0);
    assert!(matches!(
        grant_with_client(
            &mut main,
            request(CHARACTER_ID, CONTROLLER_ID, 131, 9),
            hash
        )
        .await,
        Err(ScripError::Unsupported)
    ));
    assert!(matches!(
        grant_with_client(
            &mut main,
            request(CHARACTER_ID, CONTROLLER_ID, 131, 9),
            &fault_hash
        )
        .await,
        Err(ScripError::Conflict(_))
    ));
    assert_eq!(
        test_wallet(&other, CONTROLLER_ID, "HouseCredit").await,
        Some(131)
    );
    assert_eq!(
        test_wallet(&other, CONTROLLER_ID, "Solaris").await,
        Some(19)
    );
    println!("PASS: exact target, missing/existing wallet, concurrent replay, offline/grace/identity/overflow guards and verified rollback");
}
