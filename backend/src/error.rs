use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::json;

#[derive(Debug, Clone, thiserror::Error)]
#[error("{code}")]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
}
impl ApiError {
    pub fn new(status: StatusCode, code: &'static str) -> Self {
        Self { status, code }
    }
    pub fn unauthorized() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "unauthorized")
    }
    pub fn unavailable() -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE, "unavailable")
    }
    /// Over a concurrency limit for now. The webapp retries any 429.
    pub fn busy() -> Self {
        Self::new(StatusCode::TOO_MANY_REQUESTS, "busy")
    }
    pub fn invalid() -> Self {
        Self::new(StatusCode::BAD_REQUEST, "invalid_request")
    }
    pub fn missing() -> Self {
        Self::new(StatusCode::NOT_FOUND, "project_not_found")
    }
    /// The account deleted this map. Its ID stays the account's, so devices
    /// that still keep the map can tell it was deleted from one never known.
    pub fn deleted() -> Self {
        Self::new(StatusCode::NOT_FOUND, "project_deleted")
    }
    /// The account would keep more maps or bytes in the cloud than its quota
    /// allows. Deleting cloud maps makes room.
    pub fn quota_exceeded() -> Self {
        Self::new(StatusCode::UNPROCESSABLE_ENTITY, "quota_exceeded")
    }
    /// The account holds every project ID its quota allows. Deleted maps keep
    /// theirs, so only maps it already has can be stored.
    pub fn id_quota_exceeded() -> Self {
        Self::new(StatusCode::UNPROCESSABLE_ENTITY, "id_quota_exceeded")
    }
}
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({"error":{"code":self.code}}))).into_response()
    }
}
impl From<sqlx::Error> for ApiError {
    fn from(_: sqlx::Error) -> Self {
        Self::unavailable()
    }
}
impl From<mindgrab_state::StateError> for ApiError {
    fn from(error: mindgrab_state::StateError) -> Self {
        let code = match error {
            mindgrab_state::StateError::ResourceLimit => "resource_limit",
            mindgrab_state::StateError::MissingDependencies => "missing_dependencies",
            // Another map holds the id: the save belongs elsewhere.
            mindgrab_state::StateError::UnrelatedHistory => {
                return Self::new(StatusCode::CONFLICT, "unrelated_history");
            }
            _ => "invalid_document",
        };
        Self::new(StatusCode::UNPROCESSABLE_ENTITY, code)
    }
}
pub type Result<T> = std::result::Result<T, ApiError>;
