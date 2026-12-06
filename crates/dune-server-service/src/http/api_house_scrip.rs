use std::net::SocketAddr;

use axum::extract::{ConnectInfo, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::Json;
use serde::Deserialize;
use serde_json::json;

use crate::postgres::house_scrip::{
    self, GrantInput, GrantRequest, GrantResponse, ScripError, ScripPreview,
};

use super::api_runs::ApiError;
use super::AppState;

// This service normally listens on the VM's loopback interface; the desktop
// reaches it through the existing SSH management tunnel. This new wallet
// action must not become accessible on a custom non-loopback bind. Do not trust
// forwarded headers, browser Origin, or non-loopback DNS Host names.
fn require_local(socket: SocketAddr, headers: &HeaderMap) -> Result<(), ApiError> {
    let authority = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<axum::http::uri::Authority>().ok());
    let local_host = authority
        .as_ref()
        .is_some_and(|a| matches!(a.host(), "127.0.0.1" | "localhost" | "[::1]"));
    if socket.ip().is_loopback() && local_host && !headers.contains_key(header::ORIGIN) {
        return Ok(());
    }
    Err(ApiError {
        status: StatusCode::FORBIDDEN,
        message: "Use the desktop management tunnel to access House Scrip.".into(),
    })
}

impl From<ScripError> for ApiError {
    fn from(err: ScripError) -> Self {
        let status = match err {
            ScripError::BadRequest(_) => StatusCode::BAD_REQUEST,
            ScripError::NotFound => StatusCode::NOT_FOUND,
            ScripError::Conflict(_) => StatusCode::CONFLICT,
            ScripError::Unsupported => StatusCode::NOT_IMPLEMENTED,
            ScripError::Connection | ScripError::Database(_) | ScripError::UncertainCommit => {
                StatusCode::SERVICE_UNAVAILABLE
            }
        };
        Self {
            status,
            message: err.to_string(),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreviewQuery {
    character_id: String,
}

pub async fn preview(
    ConnectInfo(socket): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    State(state): State<AppState>,
    Query(query): Query<PreviewQuery>,
) -> Result<Json<ScripPreview>, ApiError> {
    require_local(socket, &headers)?;
    let id = house_scrip::parse_character_id(&query.character_id)?;
    let cluster = state
        .env
        .cluster
        .get()
        .await
        .map_err(|_| ScripError::Connection)?;
    Ok(Json(
        house_scrip::inspect(&state.env.pg, &cluster.namespace, id).await?,
    ))
}

pub async fn grant(
    ConnectInfo(socket): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    State(state): State<AppState>,
    Json(request): Json<GrantRequest>,
) -> Result<Json<GrantResponse>, ApiError> {
    require_local(socket, &headers)?;
    let input = GrantInput::try_from(request)?;
    static GRANT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let _guard = GRANT.try_acquire().map_err(|_| {
        ScripError::Conflict(
            "Another House Scrip grant is in progress. Refresh before trying again.",
        )
    })?;
    let cluster = state
        .env
        .cluster
        .get()
        .await
        .map_err(|_| ScripError::Connection)?;
    let outcome = house_scrip::grant(&state.env.pg, &cluster.namespace, input).await;
    let payload = json!({ "currency": "House Scrip", "amount": input.amount() });
    let error = outcome.as_ref().err().map(ToString::to_string);
    if state
        .store
        .record_admin_command(
            "HouseScrip.Grant",
            &payload,
            outcome.is_ok(),
            error.as_deref(),
        )
        .is_err()
    {
        // A confirmed grant must not become a retryable error merely because
        // app history is unavailable. Never log wallet/player identifiers.
        tracing::warn!("could not record House Scrip history");
    }
    Ok(Json(outcome?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn accepts_the_native_tunnel_not_browser_or_outside_connections() {
        let mut headers = HeaderMap::new();
        let loopback = "127.0.0.1:49152".parse().unwrap();
        assert!(require_local(loopback, &headers).is_err());
        headers.insert(header::HOST, HeaderValue::from_static("127.0.0.1:49152"));
        assert!(require_local(loopback, &headers).is_ok());
        assert!(require_local("192.0.2.1:49152".parse().unwrap(), &headers).is_err());
        headers.insert(
            header::ORIGIN,
            HeaderValue::from_static("https://sample.example"),
        );
        assert!(require_local(loopback, &headers).is_err());
        headers.remove(header::ORIGIN);
        headers.insert(
            header::HOST,
            HeaderValue::from_static("sample.example:49152"),
        );
        assert!(require_local(loopback, &headers).is_err());
    }

    #[test]
    fn admin_publish_cannot_send_house_scrip_to_the_message_queue() {
        let spec = crate::admin::commands::find_command("HouseScrip").unwrap();
        assert!(!spec.allow_all_players);
        assert!(matches!(
            crate::admin::commands::validate_and_build("HouseScrip", &serde_json::Map::new()),
            Err(crate::admin::commands::ValidationError::DedicatedWorkflow)
        ));
    }
}
