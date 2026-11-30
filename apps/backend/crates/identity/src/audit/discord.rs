//! The Discord messages of the audit trail, as pure builders.
//!
//! * [`audit_line`]: the line posted to the audit-log channel for every audited action. A
//!   readable sentence, with the time and the technical action key as small text. It never pings.
//! * [`transaction_line`]: the line posted to the transaction channel for a bank movement.
//! * [`withdraw_review_card`]: the card posted to the transaction channel for a new withdrawal
//!   request, with Approve and Reject buttons handled by the bot (`v1:bank:approve:{id}`,
//!   `v1:bank:reject:{id}`).
//!
//! The service gathers the facts (people, amounts) and sends; nothing here touches the database.

use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use serde_json::Value;

use crate::discord_ui::{
    ButtonStyle, Locale, Mentions, PostContext, Tone, button, container, decimal_from_json, header,
    link_button, message, plain, row, silver, text, ts, user_mention,
};

/// Custom id of the Approve button on a withdrawal review card.
#[must_use]
pub fn approve_custom_id(transaction_id: i64) -> String {
    format!("v1:bank:approve:{transaction_id}")
}

/// Custom id of the Reject button on a withdrawal review card.
#[must_use]
pub fn reject_custom_id(transaction_id: i64) -> String {
    format!("v1:bank:reject:{transaction_id}")
}

/// A member named in a message: a mention when the Discord id is known, the username otherwise.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Person {
    pub discord_id: Option<String>,
    pub username: String,
}

impl Person {
    fn display(&self) -> String {
        match self
            .discord_id
            .as_deref()
            .filter(|id| !id.trim().is_empty())
        {
            Some(id) => user_mention(id),
            None => plain(&self.username, 80),
        }
    }
}

fn person_or(person: Option<&Person>, fallback: &str) -> String {
    person.map_or_else(|| fallback.to_owned(), Person::display)
}

/// What the audit-log line is about.
#[derive(Clone, Debug)]
pub struct AuditFacts<'a> {
    pub action: &'a str,
    pub entity_type: Option<&'a str>,
    pub entity_id: Option<i64>,
    /// Who acted; `None` for the system (workers, automatic steps).
    pub actor: Option<Person>,
    /// The member the action is about, when there is one.
    pub target: Option<Person>,
    /// Silver moved, when the action moves silver.
    pub amount: Option<Decimal>,
    pub details: Option<&'a Value>,
    pub at: DateTime<Utc>,
}

impl AuditFacts<'_> {
    fn detail(&self, key: &str) -> Option<&Value> {
        self.details.and_then(|details| details.get(key))
    }

    fn detail_str(&self, key: &str) -> Option<String> {
        self.detail(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| plain(value, 100))
    }

    fn detail_i64(&self, key: &str) -> Option<i64> {
        self.detail(key).and_then(Value::as_i64)
    }
}

/// The readable sentence of an audited action, without the small-text line.
#[must_use]
#[allow(clippy::too_many_lines)]
pub fn audit_sentence(facts: &AuditFacts<'_>, locale: Locale) -> String {
    let l = |it: String, en: String| locale.pick(it, en);
    let actor = format!(
        "**{}**",
        person_or(facts.actor.as_ref(), locale.pick("Sistema", "System"))
    );
    let target = person_or(facts.target.as_ref(), locale.pick("un membro", "a member"));
    let id = facts
        .entity_id
        .map_or_else(String::new, |id| format!("#{id}"));
    let amount = facts.amount.map_or_else(String::new, |value| {
        format!(" · {} silver", silver(value, locale))
    });
    let named = |key: &str| {
        facts
            .detail_str(key)
            .map_or_else(|| id.clone(), |name| format!("**{name}**"))
    };

    match facts.action {
        "WITHDRAW_REQUESTED" => l(
            format!("{actor} ha chiesto il prelievo {id}{amount}"),
            format!("{actor} requested withdrawal {id}{amount}"),
        ),
        "WITHDRAW_ACCEPTED" => l(
            format!("{actor} ha approvato il prelievo {id} di {target}{amount}"),
            format!("{actor} approved withdrawal {id} of {target}{amount}"),
        ),
        "WITHDRAW_REJECTED" => l(
            format!("{actor} ha rifiutato il prelievo {id} di {target}{amount}"),
            format!("{actor} rejected withdrawal {id} of {target}{amount}"),
        ),
        "TRANSACTION_CREATED" | "TRANSACTION_CREATED_MANUAL" => l(
            format!("{actor} ha registrato la transazione {id} per {target}{amount}"),
            format!("{actor} recorded transaction {id} for {target}{amount}"),
        ),
        "TRANSACTION_UPDATED" => l(
            format!("{actor} ha modificato la transazione {id} di {target}{amount}"),
            format!("{actor} edited transaction {id} of {target}{amount}"),
        ),
        "TRANSACTION_DELETED" => l(
            format!("{actor} ha eliminato la transazione {id} di {target}{amount}"),
            format!("{actor} deleted transaction {id} of {target}{amount}"),
        ),
        "SPLIT_SHARE_DONATED" => {
            let split = facts
                .detail_i64("split_id")
                .map_or_else(String::new, |split| format!(" #{split}"));
            l(
                format!(
                    "{actor} ha donato alla banca della gilda la sua quota dello split{split}{amount}"
                ),
                format!("{actor} donated their share of split{split} to the guild bank{amount}"),
            )
        }
        "SPLIT_COMPLETED" => l(
            format!("{actor} ha completato lo split {id}"),
            format!("{actor} completed split {id}"),
        ),
        "SPLIT_LOST" => l(
            format!("{actor} ha segnato lo split {id} come perso"),
            format!("{actor} marked split {id} as lost"),
        ),
        "SPLIT_NOT_COMPLETED" => l(
            format!("{actor} ha segnato lo split {id} come non completato"),
            format!("{actor} marked split {id} as not completed"),
        ),
        "SPLIT_ARCHIVED" => l(
            format!("{actor} ha archiviato lo split {id}"),
            format!("{actor} archived split {id}"),
        ),
        "SPLIT_UNARCHIVED" => l(
            format!("{actor} ha tolto dall'archivio lo split {id}"),
            format!("{actor} restored split {id} from the archive"),
        ),
        "REGEAR_REQUESTED" => l(
            format!("{actor} ha chiesto il regear {id}"),
            format!("{actor} requested regear {id}"),
        ),
        "REGEAR_SELF_REPORTED" => l(
            format!("{actor} ha segnalato una morte per il regear {id}"),
            format!("{actor} reported a death for regear {id}"),
        ),
        "REGEAR_ACCEPTED" => l(
            format!("{actor} ha approvato il regear {id}{amount}"),
            format!("{actor} approved regear {id}{amount}"),
        ),
        "REGEAR_REJECTED" => l(
            format!("{actor} ha rifiutato il regear {id}"),
            format!("{actor} rejected regear {id}"),
        ),
        "REGEAR_EXTRACTED" => {
            let found = facts.detail_i64("deaths_inserted").unwrap_or(0);
            l(
                format!("Morti estratte per il regear dall'evento {id}: {found} nuove"),
                format!("Deaths extracted for regear from event {id}: {found} new"),
            )
        }
        "REGEAR_SETTINGS_SET" => l(
            format!("{actor} ha aggiornato le impostazioni dei regear"),
            format!("{actor} updated the regear settings"),
        ),
        "WARN_ISSUE" => {
            let active = facts.detail_i64("active_count");
            let suffix_it = active.map_or_else(String::new, |count| {
                format!(
                    " · {count} {}",
                    if count == 1 { "attivo" } else { "attivi" }
                )
            });
            let suffix_en = active.map_or_else(String::new, |count| format!(" · {count} active"));
            l(
                format!("{actor} ha dato un warn a {target}{suffix_it}"),
                format!("{actor} warned {target}{suffix_en}"),
            )
        }
        "WARN_REVOKE" => l(
            format!("{actor} ha revocato un warn a {target}"),
            format!("{actor} revoked a warn of {target}"),
        ),
        "WARN_ESCALATION_OPEN" => {
            let count = facts
                .detail_i64("warn_count")
                .map_or_else(String::new, |count| format!(" {count}"));
            l(
                format!("{target} ha raggiunto{count} warn: aperta la segnalazione {id}"),
                format!("{target} reached{count} warns: escalation {id} opened"),
            )
        }
        "WARN_ESCALATION_ACK" => l(
            format!("{actor} ha preso in carico la segnalazione {id} su {target}"),
            format!("{actor} took on escalation {id} about {target}"),
        ),
        "EVENT_CREATED" => l(
            format!("{actor} ha creato l'evento {}", named("title")),
            format!("{actor} created the event {}", named("title")),
        ),
        "EVENT_REMINDER_REQUESTED" => l(
            format!("{actor} ha inviato il promemoria dell'evento {id}"),
            format!("{actor} sent the reminder for event {id}"),
        ),
        "EVENT_VOICE_CHANNEL_BOUND" => l(
            format!("{actor} ha collegato un canale vocale all'evento {id}"),
            format!("{actor} linked a voice channel to event {id}"),
        ),
        "EVENT_VOICE_CHANNEL_CLEARED" => l(
            format!("{actor} ha rimosso il canale vocale dell'evento {id}"),
            format!("{actor} removed the voice channel of event {id}"),
        ),
        "GIVEAWAY_CREATED" => l(
            format!("{actor} ha creato il giveaway {}", named("title")),
            format!("{actor} created the giveaway {}", named("title")),
        ),
        "GIVEAWAY_CANCELLED" => l(
            format!("{actor} ha annullato il giveaway {id}"),
            format!("{actor} cancelled giveaway {id}"),
        ),
        "GIVEAWAY_EXPIRED_EMPTY" => l(
            format!("Il giveaway {id} si è chiuso senza partecipanti"),
            format!("Giveaway {id} closed with no entries"),
        ),
        "GIVEAWAY_DRAWN" => l(
            format!("{target} ha vinto il giveaway {id}"),
            format!("{target} won giveaway {id}"),
        ),
        "USER_BLOCK" => l(
            format!("{actor} ha bloccato {target}"),
            format!("{actor} blocked {target}"),
        ),
        "USER_UNBLOCK" => l(
            format!("{actor} ha sbloccato {target}"),
            format!("{actor} unblocked {target}"),
        ),
        "USER_ROLE_ADD" => {
            let role = named("role_name");
            l(
                format!("{actor} ha dato a {target} il ruolo {role}"),
                format!("{actor} gave {target} the {role} role"),
            )
        }
        "USER_ROLE_REMOVE" => {
            let role = named("role_name");
            l(
                format!("{actor} ha tolto a {target} il ruolo {role}"),
                format!("{actor} removed the {role} role from {target}"),
            )
        }
        "USER_WEAPONS_UPDATED" => l(
            format!("{actor} ha aggiornato le sue armi"),
            format!("{actor} updated their weapons"),
        ),
        "USER_WEAPONS_MANAGED" => l(
            format!("{actor} ha aggiornato le armi di {target}"),
            format!("{actor} updated the weapons of {target}"),
        ),
        "USER_WEAPON_CERTIFIED" | "USER_WEAPON_UNCERTIFIED" => {
            let weapon = facts
                .detail_str("weapon_key")
                .map_or_else(String::new, |key| format!(" `{key}`"));
            if facts.action == "USER_WEAPON_CERTIFIED" {
                l(
                    format!("{actor} ha certificato {target} sull'arma{weapon}"),
                    format!("{actor} certified {target} on{weapon}"),
                )
            } else {
                l(
                    format!("{actor} ha tolto a {target} la certificazione sull'arma{weapon}"),
                    format!("{actor} removed the{weapon} certification of {target}"),
                )
            }
        }
        "ROLE_CREATE" => {
            let role = named("name");
            l(
                format!("{actor} ha creato il ruolo {role}"),
                format!("{actor} created the {role} role"),
            )
        }
        "ROLE_UPDATE" => {
            let role = named("name");
            l(
                format!("{actor} ha modificato il ruolo {role}"),
                format!("{actor} edited the {role} role"),
            )
        }
        "ROLE_DELETE" => {
            let role = named("name");
            l(
                format!("{actor} ha eliminato il ruolo {role}"),
                format!("{actor} deleted the {role} role"),
            )
        }
        "GUILD_SETTINGS_SET" => l(
            format!("{actor} ha aggiornato le impostazioni del server"),
            format!("{actor} updated the server settings"),
        ),
        "AUTOROLE_SET" => l(
            format!("{actor} ha cambiato il ruolo automatico dei nuovi membri"),
            format!("{actor} changed the automatic role for new members"),
        ),
        "PROGRESSION_SETTINGS_SET" => l(
            format!("{actor} ha aggiornato le impostazioni della progressione"),
            format!("{actor} updated the progression settings"),
        ),
        "PROGRESSION_SEASON_CREATE" => l(
            format!("{actor} ha creato la stagione {}", named("name")),
            format!("{actor} created the season {}", named("name")),
        ),
        "PROGRESSION_SEASON_UPDATE" => l(
            format!("{actor} ha modificato la stagione {id}"),
            format!("{actor} edited season {id}"),
        ),
        "PROGRESSION_SEASON_ACTIVATE" => l(
            format!("{actor} ha attivato la stagione {id}"),
            format!("{actor} activated season {id}"),
        ),
        "PROGRESSION_ADJUST" => l(
            format!("{actor} ha corretto la progressione di {target}"),
            format!("{actor} adjusted the progression of {target}"),
        ),
        "FIGHT_MERGED" => l(
            format!("{actor} ha unito degli scontri nello scontro {id}"),
            format!("{actor} merged fights into fight {id}"),
        ),
        "FIGHT_BATTLE_MOVED" => l(
            format!("{actor} ha spostato una battaglia nello scontro {id}"),
            format!("{actor} moved a battle into fight {id}"),
        ),
        "FIGHT_SPLIT" => l(
            format!("{actor} ha separato lo scontro {id}"),
            format!("{actor} split off fight {id}"),
        ),
        _ => {
            let subject = match (facts.entity_type, facts.entity_id) {
                (Some(kind), Some(entity)) => format!(" · `{kind}` #{entity}"),
                (Some(kind), None) => format!(" · `{kind}`"),
                (None, Some(entity)) => format!(" · #{entity}"),
                (None, None) => String::new(),
            };
            l(
                format!("{actor} ha registrato un'azione{subject}"),
                format!("{actor} recorded an action{subject}"),
            )
        }
    }
}

/// The audit-log line: the sentence, then `-# {time} · {ACTION_KEY}`. Bare, and it pings nobody.
#[must_use]
pub fn audit_line(facts: &AuditFacts<'_>, locale: Locale) -> Value {
    let content = format!(
        "{}\n-# {} · {}",
        audit_sentence(facts, locale),
        ts(facts.at, 't'),
        facts.action
    );
    message(vec![text(content)], &Mentions::default())
}

/// What a bank-movement line is about.
#[derive(Clone, Debug)]
pub struct TransactionFacts<'a> {
    pub transaction_id: i64,
    pub action: &'a str,
    pub amount: Option<Decimal>,
    /// The member the movement is for (`transactions.to_user_id`).
    pub member: Option<Person>,
    /// Who recorded, approved or edited it.
    pub actor: Option<Person>,
    /// `transactions.type`, e.g. `split_credit`.
    pub kind: Option<&'a str>,
    pub split_id: Option<i64>,
    /// Title of the event behind the split, when there is one.
    pub event_title: Option<String>,
    pub at: DateTime<Utc>,
}

fn source_label(facts: &TransactionFacts<'_>, locale: Locale) -> String {
    if let Some(title) = facts.event_title.as_deref() {
        return format!(" · split {}", plain(title, 80));
    }
    if let Some(split) = facts.split_id {
        return format!(" · split #{split}");
    }
    let label = match facts.kind {
        Some("regear_credit") => Some(locale.pick("regear", "regear")),
        Some("manual_adjustment") => Some(locale.pick("rettifica manuale", "manual adjustment")),
        Some("siphoned_settlement") => Some(locale.pick("energia sifonata", "siphoned energy")),
        Some("giveaway_credit") => Some(locale.pick("premio giveaway", "giveaway prize")),
        _ => None,
    };
    label.map_or_else(String::new, |label| format!(" · {label}"))
}

/// The sentence of a bank movement, without the small-text line.
#[must_use]
pub fn transaction_sentence(facts: &TransactionFacts<'_>, locale: Locale) -> String {
    let l = |it: String, en: String| locale.pick(it, en);
    let member = person_or(facts.member.as_ref(), locale.pick("un membro", "a member"));
    let actor = person_or(
        facts.actor.as_ref(),
        locale.pick("il sistema", "the system"),
    );
    let id = facts.transaction_id;
    let magnitude = facts
        .amount
        .map_or_else(|| "?".to_owned(), |value| silver(value.abs(), locale));
    let negative = facts
        .amount
        .is_some_and(|value| value.is_sign_negative() && !value.is_zero());
    let source = source_label(facts, locale);

    match facts.action {
        "WITHDRAW_ACCEPTED" => l(
            format!("**−{magnitude}** pagati a {member} · prelievo #{id} · approvato da {actor}"),
            format!(
                "**−{magnitude}** paid out to {member} · withdrawal #{id} · approved by {actor}"
            ),
        ),
        "WITHDRAW_REJECTED" => l(
            format!("Prelievo #{id} di {member} rifiutato da {actor} · {magnitude} silver"),
            format!("Withdrawal #{id} of {member} rejected by {actor} · {magnitude} silver"),
        ),
        "WITHDRAW_REQUESTED" => l(
            format!("{member} ha chiesto il prelievo #{id} · {magnitude} silver"),
            format!("{member} requested withdrawal #{id} · {magnitude} silver"),
        ),
        "SPLIT_SHARE_DONATED" => l(
            format!("**{magnitude}** da {member} alla banca della gilda{source} · quota donata"),
            format!("**{magnitude}** from {member} to the guild bank{source} · share donated"),
        ),
        "TRANSACTION_UPDATED" => l(
            format!("Transazione di {member} modificata da {actor} · ora **{magnitude}**{source}"),
            format!("Transaction of {member} edited by {actor} · now **{magnitude}**{source}"),
        ),
        "TRANSACTION_DELETED" => l(
            format!("Transazione di {member} eliminata da {actor} · {magnitude} silver{source}"),
            format!("Transaction of {member} deleted by {actor} · {magnitude} silver{source}"),
        ),
        _ => {
            let sign = if negative { "−" } else { "+" };
            l(
                format!("**{sign}{magnitude}** a {member}{source} · registrato da {actor}"),
                format!("**{sign}{magnitude}** to {member}{source} · recorded by {actor}"),
            )
        }
    }
}

/// The bank-movement line: the sentence, then `-# {time} · transaction #{id}`. Bare, no pings.
#[must_use]
pub fn transaction_line(facts: &TransactionFacts<'_>, locale: Locale) -> Value {
    let content = format!(
        "{}\n-# {} · {} #{}",
        transaction_sentence(facts, locale),
        ts(facts.at, 't'),
        locale.pick("transazione", "transaction"),
        facts.transaction_id
    );
    message(vec![text(content)], &Mentions::default())
}

/// What the withdrawal review card shows.
#[derive(Clone, Debug)]
pub struct WithdrawReview {
    pub transaction_id: i64,
    pub member: Option<Person>,
    /// Site user id of the member, for the Profile link.
    pub member_user_id: Option<i64>,
    pub amount: Option<Decimal>,
    /// What the member can still request after this request.
    pub balance: Option<Decimal>,
}

/// The withdrawal review card for the staff channel. Warning tone; Approve and Reject are
/// handled by the bot, which checks `bank.withdraw.accept` on click. Pings nobody.
#[must_use]
pub fn withdraw_review_card(review: &WithdrawReview, post: &PostContext) -> Value {
    let locale = post.locale;
    let id = review.transaction_id;
    let request = format!("{} #{id}", locale.pick("Richiesta", "Request"));
    let member = person_or(review.member.as_ref(), locale.pick("un membro", "a member"));
    let mut figures = review.amount.map_or_else(
        || {
            locale
                .pick("Importo sconosciuto", "Unknown amount")
                .to_owned()
        },
        |amount| format!("**{}** silver", silver(amount, locale)),
    );
    if let Some(balance) = review.balance {
        figures = format!(
            "{figures} · {} {}",
            locale.pick("saldo attuale", "current balance"),
            silver(balance, locale)
        );
    }
    let body = format!(
        "{}\n### {} {member}\n{figures}",
        header(&post.brand, locale.pick("Banca", "Bank"), &[&request]),
        locale.pick("Prelievo di", "Withdrawal by"),
    );

    let mut buttons = vec![
        button(
            locale.pick("Approva", "Approve"),
            &approve_custom_id(id),
            ButtonStyle::Success,
        ),
        button(
            locale.pick("Rifiuta", "Reject"),
            &reject_custom_id(id),
            ButtonStyle::Danger,
        ),
    ];
    if let Some(url) = review
        .member_user_id
        .and_then(|user_id| post.link(&format!("/users/{user_id}")))
    {
        buttons.push(link_button(locale.pick("Profilo", "Profile"), &url));
    }

    message(
        vec![container(Tone::Warning, vec![text(body), row(buttons)])],
        &Mentions::default(),
    )
}

/// The amount recorded in an audit row's details (`amount`, then `final_amount`).
#[must_use]
pub fn details_amount(details: Option<&Value>) -> Option<Decimal> {
    let details = details?;
    details
        .get("amount")
        .and_then(decimal_from_json)
        .or_else(|| details.get("final_amount").and_then(decimal_from_json))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn at() -> DateTime<Utc> {
        "2026-12-02T18:52:00Z".parse().unwrap()
    }

    fn person(id: &str, name: &str) -> Person {
        Person {
            discord_id: Some(id.to_owned()),
            username: name.to_owned(),
        }
    }

    fn post(locale: Locale) -> PostContext {
        PostContext {
            brand: "Iron Wolves".to_owned(),
            locale,
            frontend_url: "https://guild.example".to_owned(),
        }
    }

    fn withdraw_accepted(details: &Value) -> AuditFacts<'_> {
        AuditFacts {
            action: "WITHDRAW_ACCEPTED",
            entity_type: Some("TRANSACTION"),
            entity_id: Some(482),
            actor: Some(person("11", "Kaelthar")),
            target: Some(person("22", "Foxy")),
            amount: Some(Decimal::from(2_000_000)),
            details: Some(details),
            at: at(),
        }
    }

    #[test]
    fn audit_line_reads_as_a_sentence_in_italian() {
        let details = json!({ "status": "withdrawn" });
        let payload = audit_line(&withdraw_accepted(&details), Locale::It);
        assert_eq!(
            payload,
            json!({
                "flags": 32768,
                "components": [{
                    "type": 10,
                    "content": "**<@11>** ha approvato il prelievo #482 di <@22> · 2.000.000 silver\n-# <t:1796237520:t> · WITHDRAW_ACCEPTED"
                }],
                "allowed_mentions": { "parse": [], "users": [], "roles": [] }
            })
        );
    }

    #[test]
    fn audit_line_reads_as_a_sentence_in_english() {
        let details = json!({ "status": "withdrawn" });
        let payload = audit_line(&withdraw_accepted(&details), Locale::En);
        assert_eq!(
            payload["components"][0]["content"],
            "**<@11>** approved withdrawal #482 of <@22> · 2,000,000 silver\n-# <t:1796237520:t> · WITHDRAW_ACCEPTED"
        );
        assert_eq!(payload["allowed_mentions"]["parse"], json!([]));
    }

    #[test]
    fn audit_line_names_things_from_the_details() {
        let details = json!({ "title": "ZvZ *Wed*" });
        let facts = AuditFacts {
            action: "EVENT_CREATED",
            entity_type: Some("EVENT"),
            entity_id: Some(7),
            actor: Some(Person {
                discord_id: None,
                username: "nelly".to_owned(),
            }),
            target: None,
            amount: None,
            details: Some(&details),
            at: at(),
        };
        assert_eq!(
            audit_sentence(&facts, Locale::It),
            "**nelly** ha creato l'evento **ZvZ \\*Wed\\***"
        );
        assert_eq!(
            audit_sentence(&facts, Locale::En),
            "**nelly** created the event **ZvZ \\*Wed\\***"
        );
    }

    #[test]
    fn an_unknown_action_still_reads_and_keeps_its_key() {
        let facts = AuditFacts {
            action: "SOMETHING_NEW",
            entity_type: Some("THING"),
            entity_id: Some(3),
            actor: None,
            target: None,
            amount: None,
            details: None,
            at: at(),
        };
        assert_eq!(
            audit_sentence(&facts, Locale::It),
            "**Sistema** ha registrato un'azione · `THING` #3"
        );
        let payload = audit_line(&facts, Locale::En);
        let content = payload["components"][0]["content"].as_str().unwrap();
        assert!(content.starts_with("**System** recorded an action · `THING` #3"));
        assert!(content.ends_with("· SOMETHING_NEW"));
    }

    #[test]
    fn warn_counts_agree_in_italian() {
        let one = json!({ "active_count": 1 });
        let facts = AuditFacts {
            action: "WARN_ISSUE",
            entity_type: Some("USER_WARN"),
            entity_id: Some(9),
            actor: Some(person("11", "Kaelthar")),
            target: Some(person("22", "Foxy")),
            amount: None,
            details: Some(&one),
            at: at(),
        };
        assert_eq!(
            audit_sentence(&facts, Locale::It),
            "**<@11>** ha dato un warn a <@22> · 1 attivo"
        );
        assert_eq!(
            audit_sentence(&facts, Locale::En),
            "**<@11>** warned <@22> · 1 active"
        );
    }

    fn split_credit() -> TransactionFacts<'static> {
        TransactionFacts {
            transaction_id: 9921,
            action: "TRANSACTION_CREATED_MANUAL",
            amount: Some(Decimal::from(1_540_000)),
            member: Some(person("33", "Nyx")),
            actor: Some(person("11", "Kaelthar")),
            kind: Some("split_credit"),
            split_id: Some(12),
            event_title: Some("ZvZ Mercoledì".to_owned()),
            at: at(),
        }
    }

    #[test]
    fn transaction_line_in_italian() {
        let payload = transaction_line(&split_credit(), Locale::It);
        assert_eq!(
            payload,
            json!({
                "flags": 32768,
                "components": [{
                    "type": 10,
                    "content": "**+1.540.000** a <@33> · split ZvZ Mercoledì · registrato da <@11>\n-# <t:1796237520:t> · transazione #9921"
                }],
                "allowed_mentions": { "parse": [], "users": [], "roles": [] }
            })
        );
    }

    #[test]
    fn transaction_line_in_english() {
        let payload = transaction_line(&split_credit(), Locale::En);
        assert_eq!(
            payload["components"][0]["content"],
            "**+1,540,000** to <@33> · split ZvZ Mercoledì · recorded by <@11>\n-# <t:1796237520:t> · transaction #9921"
        );
    }

    #[test]
    fn a_paid_withdrawal_is_a_debit() {
        let facts = TransactionFacts {
            action: "WITHDRAW_ACCEPTED",
            split_id: None,
            event_title: None,
            kind: Some("split_credit"),
            ..split_credit()
        };
        assert_eq!(
            transaction_sentence(&facts, Locale::En),
            "**−1,540,000** paid out to <@33> · withdrawal #9921 · approved by <@11>"
        );
        assert_eq!(
            transaction_sentence(&facts, Locale::It),
            "**−1.540.000** pagati a <@33> · prelievo #9921 · approvato da <@11>"
        );
    }

    fn review() -> WithdrawReview {
        WithdrawReview {
            transaction_id: 482,
            member: Some(person("22", "Foxy")),
            member_user_id: Some(5),
            amount: Some(Decimal::from(2_000_000)),
            balance: Some(Decimal::from(12_450_000)),
        }
    }

    #[test]
    fn withdraw_review_card_in_italian() {
        let payload = withdraw_review_card(&review(), &post(Locale::It));
        assert_eq!(
            payload,
            json!({
                "flags": 32768,
                "components": [{
                    "type": 17,
                    "accent_color": 0x00F0_B232,
                    "components": [
                        {
                            "type": 10,
                            "content": "-# ⚔ Iron Wolves · Banca · Richiesta #482\n### Prelievo di <@22>\n**2.000.000** silver · saldo attuale 12.450.000"
                        },
                        {
                            "type": 1,
                            "components": [
                                { "type": 2, "style": 3, "label": "Approva", "custom_id": "v1:bank:approve:482" },
                                { "type": 2, "style": 4, "label": "Rifiuta", "custom_id": "v1:bank:reject:482" },
                                { "type": 2, "style": 5, "label": "Profilo", "url": "https://guild.example/users/5" }
                            ]
                        }
                    ]
                }],
                "allowed_mentions": { "parse": [], "users": [], "roles": [] }
            })
        );
    }

    #[test]
    fn withdraw_review_card_in_english() {
        let payload = withdraw_review_card(&review(), &post(Locale::En));
        let card = &payload["components"][0];
        assert_eq!(
            card["components"][0]["content"],
            "-# ⚔ Iron Wolves · Bank · Request #482\n### Withdrawal by <@22>\n**2,000,000** silver · current balance 12,450,000"
        );
        let buttons = &card["components"][1]["components"];
        assert_eq!(buttons[0]["label"], "Approve");
        assert_eq!(buttons[0]["custom_id"], "v1:bank:approve:482");
        assert_eq!(buttons[1]["label"], "Reject");
        assert_eq!(buttons[1]["custom_id"], "v1:bank:reject:482");
        assert_eq!(buttons[2]["label"], "Profile");
    }

    #[test]
    fn withdraw_review_card_without_a_site_has_no_profile_link() {
        let mut context = post(Locale::En);
        context.frontend_url = String::new();
        let payload = withdraw_review_card(&review(), &context);
        let buttons = payload["components"][0]["components"][1]["components"]
            .as_array()
            .unwrap();
        assert_eq!(buttons.len(), 2);
    }

    #[test]
    fn details_amount_reads_both_keys() {
        assert_eq!(
            details_amount(Some(&json!({ "amount": "1500.00" }))),
            Some(Decimal::new(150_000, 2))
        );
        assert_eq!(
            details_amount(Some(&json!({ "final_amount": "900" }))),
            Some(Decimal::from(900))
        );
        assert_eq!(details_amount(None), None);
    }
}
