//! Buffs and debuffs on members.
//!
//! The catalog (`buff_definitions`) and the assignments live here, together with the pure
//! [`resolver`] every consumer uses: split weights, the XP multiplier and regear. Split buffs are
//! a weight multiplier, so they are always paid by the other participants, never by the guild.

#![allow(
    missing_docs,
    clippy::missing_errors_doc,
    clippy::must_use_candidate,
    clippy::missing_panics_doc
)]

pub mod models;
pub mod resolver;
pub mod router;
pub mod service;

pub use router::router;
