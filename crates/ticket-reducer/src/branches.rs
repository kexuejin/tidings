//! Extended decision table for the state coordinator (design §1.2.2 / phase 1).
//!
//! Every judgement the reducer cannot compute locally arrives in `Event.facts`
//! (seat verdict, team target, plan gate, stage count, timers, CLI verdict).
//! The reducer only selects effects; the host owns their execution. There is
//! no clock, IO, coroutine or random source in this module.
//!
//! The two prompt entry points (`prompt` / `invoke_prompt`) are handled by
//! ONE table selected through `Event.entry`/`kind`; invoke-specific branches
//! are expressible as facts, so the old "same judgement written twice" shape
//! cannot regress here.

#![forbid(unsafe_code)]

use serde_json::Value;

use crate::contract::{Decision, Effect, EffectReceipt, Event, OrchestratorState, effect_identity};

fn sv(text: &str) -> Value {
    Value::String(text.to_string())
}

fn iv(value: i64) -> Value {
    Value::from(value)
}

fn fx(event_id: &str, ordinal: usize, kind: &str, fields: Vec<(&str, Value)>) -> Effect {
    let payload: std::collections::BTreeMap<String, Value> = fields
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect();
    let (effect_id, idempotency_key) = effect_identity(event_id, ordinal, kind, &payload);
    Effect {
        effect_id,
        idempotency_key,
        kind: kind.to_string(),
        payload,
    }
}

/// Card JSON stays in the host (design §2.4 ruling b): the reducer emits a
/// `CardSpec` of primitive fields so frame budgets keep a single owner.
fn card_spec(event: &Event, state: &str, banner: &str, percent: i64, title: &str) -> Value {
    let rev = event.fact_i64("card_rev", 1);
    let mut spec = serde_json::Map::new();
    spec.insert("artifacts".to_string(), Value::Array(Vec::new()));
    spec.insert("banner".to_string(), sv(banner));
    spec.insert("percent".to_string(), iv(percent));
    spec.insert("rev".to_string(), iv(rev));
    spec.insert("state".to_string(), sv(state));
    spec.insert("title".to_string(), sv(title));
    Value::Object(spec)
}

fn finish(
    state: &OrchestratorState,
    event: &Event,
    effects: Vec<Effect>,
    stage: Option<&str>,
) -> Decision {
    let mut next = state.clone();
    if event.facts.contains_key("facts_version") {
        next.facts_version = event.fact_str("facts_version").to_string();
    }
    if let (Some(stage), Some(ticket_id)) = (
        stage,
        event.payload.get("ticket_id").and_then(Value::as_str),
    ) && let Some(ticket) = next.tickets.get_mut(ticket_id)
    {
        ticket.stage = stage.to_string();
        ticket.rev += 1;
    }
    for effect in &effects {
        next.outbox.push(EffectReceipt {
            effect_id: effect.effect_id.clone(),
            idempotency_key: effect.idempotency_key.clone(),
            status: "pending".to_string(),
        });
    }
    Decision {
        effects,
        new_state: next,
    }
}

fn noop(state: &OrchestratorState, event: &Event) -> Decision {
    finish(state, event, Vec::new(), None)
}

fn is_invoke(event: &Event) -> bool {
    event.kind == "invoke_prompt" || event.fact_str("entry") == "invoke_prompt"
}

fn blocked_card(event: &Event, reason: &str, code: &str) -> Effect {
    let mut fields = vec![
        ("card_spec", card_spec(event, "blocked", reason, 0, reason)),
        ("code", sv(code)),
    ];
    if !event.fact_str("team_id").is_empty() {
        fields.push(("team_id", sv(event.fact_str("team_id"))));
    }
    fx(&event.event_id, 0, "PublishCard", fields)
}

fn complete(event: &Event, ordinal: usize, outcome: &str, text: &str) -> Effect {
    fx(
        &event.event_id,
        ordinal,
        "CompleteTicket",
        vec![("outcome", sv(outcome)), ("text", sv(text))],
    )
}

/// Host-computed local acknowledgement for the desktop minimal wiring spike.
///
/// The host marks a prompt with `local_deterministic_ack` and supplies the
/// already-projected `card_title`. This emits exactly one `PublishCard` and
/// starts no worker: a UI message can produce a visible, honestly-labelled
/// local reply without pretending an LLM agent answered. The judgement is
/// host-owned (a fact), so every existing branch keeps its behaviour when the
/// fact is absent.
fn local_deterministic_ack(state: &OrchestratorState, event: &Event) -> Option<Decision> {
    if !event.fact_bool("local_deterministic_ack") {
        return None;
    }
    let title = event.fact_str("card_title");
    if title.is_empty() {
        return None;
    }
    Some(finish(
        state,
        event,
        vec![fx(
            &event.event_id,
            0,
            "PublishCard",
            vec![(
                "card_spec",
                card_spec(event, "open", event.fact_str("card_banner"), 0, title),
            )],
        )],
        None,
    ))
}

/// Routes that follow the five-branch table. Returns `None` when the legacy
/// table already owns the decision; the caller then keeps its result.
pub fn extended(state: &OrchestratorState, event: &Event) -> Option<Decision> {
    let entry = if event.kind.is_empty() {
        event.fact_str("entry")
    } else {
        event.kind.as_str()
    };
    match entry {
        "prompt" | "invoke_prompt" => prompt_tail(state, event),
        "card_action" => card_action(state, event),
        "worker_result" => worker_result(state, event),
        "watchdog_tick" => watchdog(state, event),
        "timer_fired" => timer(state, event),
        "approval_decided" => approval(state, event),
        "merge_result" => merge_result(state, event),
        "verification_result" => verification(state, event),
        "discussion_result" => discussion(state, event),
        _ => Some(noop(state, event)),
    }
}

/// The tail of both prompt trees, after abort / blocked / steer / discuss.
/// The caller supplies the legacy five-branch decision so this table can
/// decide whether to keep it or replace the "new intake" fall-through.
pub fn prompt_tail_with_legacy(
    state: &OrchestratorState,
    event: &Event,
    legacy: &Decision,
) -> Decision {
    // Host-declared local ack wins before the five-branch table. Absent the
    // fact this is a no-op, so recorded prompt vectors are byte-identical.
    if let Some(decision) = local_deterministic_ack(state, event) {
        return decision;
    }
    let primary = legacy
        .effects
        .first()
        .map(|e| e.kind.as_str())
        .unwrap_or("");
    if !primary.is_empty() && primary != "StartWorker" {
        return legacy.clone();
    }
    match prompt_tail(state, event) {
        Some(decision) => decision,
        None => legacy.clone(),
    }
}

fn prompt_tail(state: &OrchestratorState, event: &Event) -> Option<Decision> {
    // Same single judgement for the `extended()` prompt path; the fact is the
    // only switch, so the two prompt entry points cannot diverge.
    if let Some(decision) = local_deterministic_ack(state, event) {
        return Some(decision);
    }
    let invoke = is_invoke(event);
    let stage = event.fact_str("stage");
    let trimmed = event.fact_bool("trimmed_nonblank");

    // Invoke-only: prototype follow-up produces a direction card, never a new ticket.
    if invoke && stage == "prototype" && trimmed {
        let effects = vec![
            fx(
                &event.event_id,
                0,
                "PublishCard",
                vec![(
                    "card_spec",
                    card_spec(
                        event,
                        "prototype",
                        "direction pending",
                        25,
                        event.payload_str("text"),
                    ),
                )],
            ),
            complete(event, 1, "prototype", "Direction pending"),
        ];
        return Some(finish(state, event, effects, None));
    }
    // Invoke-only: a follow-up during the proposal countdown supersedes the
    // old ticket before a new one is started (chain-... cancel in Kotlin).
    if invoke && stage == "proposed" {
        let effects = vec![
            fx(
                &event.event_id,
                0,
                "CancelJob",
                vec![("reason", sv("Superseded by a new message"))],
            ),
            fx(
                &event.event_id,
                1,
                "StartWorker",
                vec![
                    ("agent_key", sv(event.fact_str("agent_key"))),
                    ("prompt", sv(event.payload_str("text"))),
                    ("rev", iv(1)),
                    ("ticket_id", sv(event.payload_str("ticket_id"))),
                ],
            ),
        ];
        return Some(finish(state, event, effects, None));
    }

    // Group-only cognitive triage on the invoke bridge: explicit dispatch
    // (agentKey present) is never downgraded to a read-only discussion.
    if invoke
        && event.fact_bool("group_present")
        && event.fact_i64("cognitive_intent", 1) == 0
        && !event.fact_bool("explicit_dispatch")
    {
        let effects = vec![fx(
            &event.event_id,
            0,
            "StartDiscussion",
            vec![
                ("conv_id", sv(&event.conv_id)),
                ("text", sv(event.payload_str("text"))),
            ],
        )];
        return Some(finish(state, event, effects, None));
    }

    // Seat authorization: the host computed the verdict; the reducer turns a
    // denial into a request + a group-visible blocked card (no local-only notice).
    if event.fact_bool("seat_denied") {
        let reason = event.fact_str("denial_reason");
        let mut effects = vec![
            fx(
                &event.event_id,
                0,
                "RequestApproval",
                vec![
                    ("agent_id", sv(event.fact_str("denial_agent_id"))),
                    ("node_id", sv(event.payload_str("sender_peer_id"))),
                    ("reason", sv(reason)),
                    ("scope", sv("seat-dispatch")),
                ],
            ),
            blocked_card(event, reason, "NOT_AUTHORIZED"),
        ];
        if invoke {
            effects.push(complete(event, 2, "blocked", "Team dispatch denied"));
        }
        return Some(finish(state, event, effects, None));
    }

    // Team target resolution: no silent fallback to the default single baton.
    let team_target = event.fact_i64("team_target", 0);
    if team_target != 0 {
        let reason = event.fact_str("team_reason");
        let code = match team_target {
            1 => "TEAM_NOT_CONFIGURED",
            2 => "TEAM_NOT_IN_GROUP",
            3 => "TEAM_HIT",
            _ => "TEAM_UNKNOWN",
        };
        let mut effects = vec![blocked_card(event, reason, code)];
        if team_target == 3 {
            effects = vec![fx(
                &event.event_id,
                0,
                "RunTeamDispatch",
                vec![
                    ("prompt", sv(event.payload_str("text"))),
                    ("team_id", sv(event.fact_str("team_id"))),
                    ("token", sv(event.payload_str("mentioned_agent_key"))),
                ],
            )];
        }
        if invoke {
            effects.push(complete(event, effects.len(), "blocked", reason));
        }
        return Some(finish(state, event, effects, None));
    }

    // Delegation plan gate. pass / downgrade both start a worker; reject emits
    // a group-visible blocked card instead of guessing a base.
    let plan_gate = event.fact_i64("plan_gate", 0);
    if plan_gate != 0 {
        let agent_key = event.fact_str("plan_agent_key");
        let effects = if plan_gate == 3 {
            vec![blocked_card(event, "plan rejected by gate", "PLAN_REJECT")]
        } else if plan_gate == 2 {
            vec![
                fx(
                    &event.event_id,
                    0,
                    "StartWorker",
                    vec![
                        ("agent_key", sv(agent_key)),
                        ("prompt", sv(event.payload_str("text"))),
                        ("rev", iv(1)),
                        ("ticket_id", sv(event.payload_str("ticket_id"))),
                    ],
                ),
                fx(
                    &event.event_id,
                    1,
                    "PublishCard",
                    vec![(
                        "card_spec",
                        card_spec(event, "blocked", "plan downgraded", 0, "plan downgraded"),
                    )],
                ),
            ]
        } else {
            vec![fx(
                &event.event_id,
                0,
                "StartWorker",
                vec![
                    ("agent_key", sv(agent_key)),
                    ("prompt", sv(event.payload_str("text"))),
                    ("rev", iv(1)),
                    ("ticket_id", sv(event.payload_str("ticket_id"))),
                ],
            )]
        };
        return Some(finish(state, event, effects, None));
    }

    // Explicit stage chain: one StartWorker per stage, in host-declared order.
    let stages = event.fact_i64("stages_count", 0);
    if stages >= 2 {
        let mut effects = Vec::new();
        for round in 0..stages {
            effects.push(fx(
                &event.event_id,
                round as usize,
                "StartWorker",
                vec![
                    ("agent_key", sv(&format!("stage-{round}"))),
                    ("prompt", sv(event.payload_str("text"))),
                    ("rev", iv(1)),
                    ("ticket_id", sv(&format!("{}-{}", event.event_id, round))),
                ],
            ));
        }
        if invoke && !event.fact_bool("chain_dispatchable") {
            // Chain dispatcher missing: a single baton is better than a silent
            // accepted receipt with no card at all.
            return Some(finish(
                state,
                event,
                vec![fx(
                    &event.event_id,
                    0,
                    "StartWorker",
                    vec![
                        ("agent_key", sv(event.fact_str("agent_key"))),
                        ("prompt", sv(event.payload_str("text"))),
                        ("rev", iv(1)),
                        ("ticket_id", sv(event.payload_str("ticket_id"))),
                    ],
                )],
                None,
            ));
        }
        return Some(finish(state, event, effects, None));
    }

    // 1:1 plain text is NOT a dispatch (production ends after delegation
    // parsing). The legacy five-branch table's StartWorker is the "new intake"
    // fall-through; here we refuse to turn normal chat into a ticket.
    if !invoke && !event.fact_bool("group_present") && !event.fact_bool("explicit_mention") {
        return Some(noop(state, event));
    }
    None
}

fn card_action(state: &OrchestratorState, event: &Event) -> Option<Decision> {
    let action = event.payload_str("action_id");
    let ticket_id = event.payload_str("ticket_id");
    let effects = match action {
        "cancel" | "stop" | "abort" => vec![
            fx(
                &event.event_id,
                0,
                "AbortWorker",
                vec![("reason", sv("card cancel")), ("ticket_id", sv(ticket_id))],
            ),
            fx(
                &event.event_id,
                1,
                "FlipCard",
                vec![
                    ("card_id", sv(event.payload_str("card_id"))),
                    ("state", sv("aborted")),
                ],
            ),
            complete(event, 2, "aborted", "cancelled by card"),
        ],
        "start" | "retry" => {
            let mut fields = vec![
                ("agent_key", sv(event.fact_str("agent_key"))),
                ("prompt", sv(event.fact_str("dev_prompt"))),
                ("rev", iv(event.fact_i64("rev", 1))),
                ("ticket_id", sv(ticket_id)),
            ];
            if event.fact_bool("retry_allowed") {
                fields.push(("constraints", sv(event.fact_str("user_constraints"))));
            }
            let mut list = vec![fx(&event.event_id, 0, "StartWorker", fields)];
            if action == "retry" {
                list.push(fx(
                    &event.event_id,
                    1,
                    "AppendLedger",
                    vec![
                        ("namespace", sv("observe/pitfalls")),
                        ("line", sv(event.fact_str("pitfall_line"))),
                    ],
                ));
            }
            list
        }
        "bootstrap-init" => vec![
            fx(
                &event.event_id,
                0,
                "RunGit",
                vec![
                    ("args", sv("init")),
                    ("repo_path", sv(event.fact_str("repo_path"))),
                ],
            ),
            fx(
                &event.event_id,
                1,
                "StartWorker",
                vec![
                    ("agent_key", sv(event.fact_str("agent_key"))),
                    ("ticket_id", sv(ticket_id)),
                ],
            ),
        ],
        "bootstrap-cancel" => vec![
            complete(event, 0, "aborted", "bootstrap cancelled"),
            fx(
                &event.event_id,
                1,
                "FlipCard",
                vec![
                    ("card_id", sv(event.payload_str("card_id"))),
                    ("state", sv("aborted")),
                ],
            ),
        ],
        "review-patch" => vec![fx(
            &event.event_id,
            0,
            "PublishCard",
            vec![(
                "card_spec",
                card_spec(
                    event,
                    "review_ready",
                    "ready to merge",
                    100,
                    event.fact_str("card_title"),
                ),
            )],
        )],
        "merge-patch" => vec![fx(
            &event.event_id,
            0,
            "MergePatch",
            vec![
                ("card_id", sv(event.payload_str("card_id"))),
                ("patch_path", sv(event.fact_str("patch_path"))),
                ("workspace_path", sv(event.fact_str("workspace_path"))),
            ],
        )],
        "refine-pending" => vec![fx(
            &event.event_id,
            0,
            "PublishCard",
            vec![(
                "card_spec",
                card_spec(
                    event,
                    "prototype",
                    "direction pending",
                    25,
                    event.fact_str("card_title"),
                ),
            )],
        )],
        "start-proposal" => vec![fx(
            &event.event_id,
            0,
            "ArmTimer",
            vec![
                ("delay_ms", iv(event.fact_i64("countdown_ms", 3000))),
                ("kind", sv("countdown")),
                ("ticket_id", sv(ticket_id)),
            ],
        )],
        "cancel-proposal" => vec![fx(
            &event.event_id,
            0,
            "DisarmTimer",
            vec![("kind", sv("countdown")), ("ticket_id", sv(ticket_id))],
        )],
        "abandon-heal" | "reject-revision" => vec![
            fx(
                &event.event_id,
                0,
                "AbortWorker",
                vec![("reason", sv(action)), ("ticket_id", sv(ticket_id))],
            ),
            complete(event, 1, "aborted", action),
        ],
        _ => return None,
    };
    let stage = if action == "cancel"
        || action == "stop"
        || action == "abort"
        || action == "bootstrap-cancel"
    {
        Some("aborted")
    } else {
        None
    };
    Some(finish(state, event, effects, stage))
}

fn worker_result(state: &OrchestratorState, event: &Event) -> Option<Decision> {
    let verdict = event.fact_str("heal_verdict");
    let effects = match verdict {
        "nudge" => vec![fx(
            &event.event_id,
            0,
            "InvokeCli",
            vec![
                (
                    "correlation_id",
                    sv(&format!(
                        "{}:{}",
                        event.event_id,
                        event.fact_i64("round", 0)
                    )),
                ),
                ("purpose", sv("heal-next-round")),
                ("prompt", sv(event.fact_str("next_prompt"))),
            ],
        )],
        "answered" => vec![
            fx(
                &event.event_id,
                0,
                "PublishCard",
                vec![(
                    "card_spec",
                    card_spec(event, "done", "answered", 100, event.fact_str("card_title")),
                )],
            ),
            complete(event, 1, "done", "answered"),
        ],
        "review_ready" => vec![fx(
            &event.event_id,
            0,
            "PublishCard",
            vec![(
                "card_spec",
                card_spec(
                    event,
                    "review_ready",
                    "ready to merge",
                    100,
                    event.fact_str("card_title"),
                ),
            )],
        )],
        "blocked" => vec![fx(
            &event.event_id,
            0,
            "PublishCard",
            vec![(
                "card_spec",
                card_spec(
                    event,
                    "blocked",
                    event.fact_str("blocked_reason"),
                    0,
                    event.fact_str("card_title"),
                ),
            )],
        )],
        "timeout" => vec![
            fx(
                &event.event_id,
                0,
                "AbortSandboxes",
                vec![("ticket_id", sv(event.payload_str("ticket_id")))],
            ),
            complete(event, 1, "blocked", "timeout"),
        ],
        _ => return None,
    };
    Some(finish(state, event, effects, None))
}

fn watchdog(state: &OrchestratorState, event: &Event) -> Option<Decision> {
    match event.fact_str("watchdog_verdict") {
        "terminate" | "force_kill" => Some(finish(
            state,
            event,
            vec![
                fx(
                    &event.event_id,
                    0,
                    "AbortSandboxes",
                    vec![("ticket_id", sv(event.payload_str("ticket_id")))],
                ),
                complete(event, 1, "blocked", "watchdog terminate"),
            ],
            None,
        )),
        "observe" => Some(noop(state, event)),
        _ => None,
    }
}

fn timer(state: &OrchestratorState, event: &Event) -> Option<Decision> {
    if event.fact_str("timer_kind") != "countdown" {
        return Some(noop(state, event));
    }
    if !event.fact_bool("stage_is_proposed") {
        return Some(noop(state, event));
    }
    Some(finish(
        state,
        event,
        vec![fx(
            &event.event_id,
            0,
            "StartWorker",
            vec![
                ("agent_key", sv(event.fact_str("agent_key"))),
                ("prompt", sv(event.fact_str("dev_prompt"))),
                ("rev", iv(event.fact_i64("rev", 1))),
                ("ticket_id", sv(event.payload_str("ticket_id"))),
            ],
        )],
        Some("working"),
    ))
}

fn approval(state: &OrchestratorState, event: &Event) -> Option<Decision> {
    let decision = event.fact_str("approval_decision");
    let effects = if decision == "allow" {
        vec![fx(
            &event.event_id,
            0,
            "StartWorker",
            vec![
                ("agent_key", sv(event.fact_str("agent_key"))),
                ("prompt", sv(event.fact_str("dev_prompt"))),
                ("rev", iv(1)),
                ("ticket_id", sv(event.payload_str("ticket_id"))),
            ],
        )]
    } else {
        vec![blocked_card(event, "approval denied", "NOT_AUTHORIZED")]
    };
    Some(finish(state, event, effects, None))
}

fn merge_result(state: &OrchestratorState, event: &Event) -> Option<Decision> {
    let outcome = event.fact_str("merge_outcome");
    let effects = if outcome == "conflict" {
        vec![fx(
            &event.event_id,
            0,
            "PublishCard",
            vec![(
                "card_spec",
                card_spec(event, "blocked", "merge conflict", 0, "merge conflict"),
            )],
        )]
    } else {
        vec![fx(
            &event.event_id,
            0,
            "FlipCard",
            vec![
                ("card_id", sv(event.payload_str("card_id"))),
                ("state", sv("merged")),
            ],
        )]
    };
    Some(finish(state, event, effects, None))
}

fn verification(state: &OrchestratorState, event: &Event) -> Option<Decision> {
    let effects = if event.fact_bool("verification_failed") {
        vec![fx(
            &event.event_id,
            0,
            "InvokeCli",
            vec![
                ("correlation_id", sv(&format!("{}:verify", event.event_id))),
                ("purpose", sv("heal-next-round")),
                ("prompt", sv(event.fact_str("next_prompt"))),
            ],
        )]
    } else {
        vec![fx(
            &event.event_id,
            0,
            "PublishCard",
            vec![(
                "card_spec",
                card_spec(
                    event,
                    "review_ready",
                    "verification passed",
                    100,
                    event.fact_str("card_title"),
                ),
            )],
        )]
    };
    Some(finish(state, event, effects, None))
}

fn discussion(state: &OrchestratorState, event: &Event) -> Option<Decision> {
    let effects = if event.fact_bool("discussion_violated") {
        vec![fx(
            &event.event_id,
            0,
            "PublishCard",
            vec![(
                "card_spec",
                card_spec(
                    event,
                    "blocked",
                    "discussion violated",
                    0,
                    "discussion failed",
                ),
            )],
        )]
    } else {
        vec![fx(
            &event.event_id,
            0,
            "PublishCard",
            vec![(
                "card_spec",
                card_spec(
                    event,
                    "proposed",
                    "proposal ready",
                    0,
                    event.fact_str("discussion_goal"),
                ),
            )],
        )]
    };
    Some(finish(state, event, effects, None))
}
