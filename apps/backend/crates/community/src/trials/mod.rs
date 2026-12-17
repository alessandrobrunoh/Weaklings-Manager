//! Trial tracking: members accepted with a time-boxed Trial role on top of the standard role.
//!
//! `service` records trials created through the applications accept flow; `review` lists them
//! with each member's record and applies the manager's decision (keep, extend, remove);
//! `router` serves `/api/trials`.

pub mod review;
pub mod router;
pub mod service;

pub use router::router;
