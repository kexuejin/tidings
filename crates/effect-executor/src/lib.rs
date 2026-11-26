// SPDX-License-Identifier: GPL-3.0-only

//! EffectExecutor: the missing link between a reducer decision and a real side
//! effect, proven end to end with `ui.db` as the concrete sink.
//!
//! Pipeline (design §3.1/§3.2):
//!
//! 1. `ticket-reducer::decide_state_json` returns a typed `Decision` carrying an
//!    ordered `Vec<Effect>`.
//! 2. `adapter` converts each `Effect` into an `effect_store::EffectSpec`,
//!    recomputing the payload digest from the reducer's own single-source
//!    canonicalizer and refusing any key/payload drift (`CONTRACT_VIOLATION`).
//! 3. `runner` commits the whole batch through the effect-store four-phase
//!    journal, then executes rows **in decision order** (never in outbox-key
//!    order), writing `done + receipt` / `failed + error` / `uncertain` per row.
//! 4. `handler` is the injectable seam. `UiDataHandler` is the one real handler:
//!    `PublishCard` calls `tenon_ui_data::Store::create_task` (+ `task_action`
//!    for terminal states) on a host-supplied `ui.db` path. Every other effect
//!    kind returns an error and gets a `failed` receipt — no fake success.
//!
//! Paths and namespaces are always supplied by the host; this crate never
//! resolves an absolute path, reads a home directory, or spawns a process.

pub mod adapter;
pub mod handler;
pub mod runner;

pub use adapter::{adapt, adapt_effects, AdapterError};
pub use handler::{DefaultHandler, ExecContext, ExecHandler, UiDataHandler};
pub use runner::{ExecutionPolicy, EffectRunRecord, EffectRunner, RunnerError, RunStatus};
