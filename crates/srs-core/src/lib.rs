//! SQLite-backed study platform and portable FSRS-6 calculations.

#[cfg(feature = "sqlite")]
mod backup;
#[cfg(feature = "sqlite")]
pub mod db;
pub mod fsrs;
pub mod models;
#[cfg(feature = "sqlite")]
pub mod service;

pub use models::*;
#[cfg(feature = "sqlite")]
pub use service::StudyService;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Invalid(String),
    #[error("{0} not found")]
    NotFound(String),
    #[error("review event {0} already belongs to a different request")]
    EventConflict(String),
    #[error("database connection lock poisoned")]
    LockPoisoned,
    #[error(transparent)]
    #[cfg(feature = "sqlite")]
    Sqlite(#[from] rusqlite::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
}

pub type Result<T> = std::result::Result<T, Error>;

pub(crate) fn invalid(message: impl Into<String>) -> Error {
    Error::Invalid(message.into())
}
