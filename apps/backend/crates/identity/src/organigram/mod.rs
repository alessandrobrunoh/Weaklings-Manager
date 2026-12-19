//! The organigram: staff roles with their holders and the guild's logistics units.
//!
//! `service` composes the view and applies the edits; `router` serves `/api/admin/organigram`.

pub mod models;
pub mod router;
pub mod service;

pub use router::router;
