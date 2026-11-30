//! Components V2 payloads for the messages the backend posts to Discord.
//!
//! Mirrors the bot's message kit (`apps/discord-bot/src/ui`), so a message posted by the backend
//! looks like one posted by the bot:
//!
//! * a Components V2 message (`flags: 32768`), with no `content` and no `embeds`;
//! * cards sit in a container (type 17) with the tone's accent colour, log lines go bare;
//! * the header line is `-# ⚔ {brand} · {area}`, the brand being the tenant's registered name;
//! * `allowed_mentions` is always explicit: only the listed users and roles can be pinged.
//!
//! The builders only make JSON. [`context`] resolves the brand and the server language.

pub mod context;

use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde_json::{Value, json};

pub use context::{PostContext, remember_tenant};

/// The Components V2 message flag (`1 << 15`).
pub const COMPONENTS_V2: u64 = 1 << 15;

/// The glyph that opens the header line.
pub const HEADER_GLYPH: &str = "⚔";

/// The language of a public message.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Locale {
    It,
    En,
}

impl Locale {
    /// Italian for any `it*` Discord locale, English otherwise.
    #[must_use]
    pub fn from_discord(locale: &str) -> Self {
        if locale.trim().to_ascii_lowercase().starts_with("it") {
            Self::It
        } else {
            Self::En
        }
    }

    /// The pinned language of the `discord_locale` setting; `None` for `auto` (or junk).
    #[must_use]
    pub fn from_setting(setting: &str) -> Option<Self> {
        match setting.trim() {
            "it" => Some(Self::It),
            "en" => Some(Self::En),
            _ => None,
        }
    }

    /// Picks the Italian or the English copy.
    #[must_use]
    pub fn pick<T>(self, it: T, en: T) -> T {
        match self {
            Self::It => it,
            Self::En => en,
        }
    }
}

/// The six tones of the message catalogue: one accent colour each.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    Brand,
    Success,
    Info,
    Warning,
    Denied,
    Error,
}

impl Tone {
    /// The container accent colour.
    #[must_use]
    pub const fn color(self) -> u32 {
        match self {
            Self::Brand => 0x00C5_A059,
            Self::Success => 0x0023_A55A,
            Self::Info => 0x0058_65F2,
            Self::Warning => 0x00F0_B232,
            Self::Denied => 0x0080_848E,
            Self::Error => 0x00F2_3F43,
        }
    }
}

/// Button styles of interactive (non-link) buttons.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ButtonStyle {
    Primary,
    Secondary,
    Success,
    Danger,
}

impl ButtonStyle {
    const fn code(self) -> u8 {
        match self {
            Self::Primary => 1,
            Self::Secondary => 2,
            Self::Success => 3,
            Self::Danger => 4,
        }
    }
}

/// Who a message may ping. Nothing pings unless it is listed here.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Mentions {
    pub users: Vec<String>,
    pub roles: Vec<String>,
}

/// A text display (type 10).
#[must_use]
pub fn text(content: impl Into<String>) -> Value {
    json!({ "type": 10, "content": content.into() })
}

/// A container (type 17) with the tone's accent colour.
#[must_use]
pub fn container(tone: Tone, components: Vec<Value>) -> Value {
    json!({ "type": 17, "accent_color": tone.color(), "components": Value::Array(components) })
}

/// An action row (type 1).
#[must_use]
pub fn row(components: Vec<Value>) -> Value {
    json!({ "type": 1, "components": Value::Array(components) })
}

/// An interactive button (type 2).
#[must_use]
pub fn button(label: &str, custom_id: &str, style: ButtonStyle) -> Value {
    json!({ "type": 2, "style": style.code(), "label": label, "custom_id": custom_id })
}

/// A link button (type 2, style 5).
#[must_use]
pub fn link_button(label: &str, url: &str) -> Value {
    json!({ "type": 2, "style": 5, "label": label, "url": url })
}

/// `-# ⚔ {brand} · {area}[ · extra…]`. An empty brand is left out.
#[must_use]
pub fn header(brand: &str, area: &str, extra: &[&str]) -> String {
    let mut parts: Vec<&str> = Vec::with_capacity(extra.len() + 2);
    let brand = brand.trim();
    if !brand.is_empty() {
        parts.push(brand);
    }
    parts.push(area);
    parts.extend_from_slice(extra);
    format!("-# {HEADER_GLYPH} {}", parts.join(" · "))
}

/// Wraps top-level components into a Components V2 message body for
/// `POST /channels/{id}/messages`.
#[must_use]
pub fn message(components: Vec<Value>, mentions: &Mentions) -> Value {
    json!({
        "flags": COMPONENTS_V2,
        "components": Value::Array(components),
        "allowed_mentions": {
            "parse": [],
            "users": mentions.users,
            "roles": mentions.roles,
        },
    })
}

/// `<@id>`
#[must_use]
pub fn user_mention(id: &str) -> String {
    format!("<@{id}>")
}

/// `<@&id>`
#[must_use]
pub fn role_mention(id: &str) -> String {
    format!("<@&{id}>")
}

/// A Discord timestamp, `<t:1733254200:t>`, shown in each reader's own time zone.
#[must_use]
pub fn ts(at: DateTime<Utc>, style: char) -> String {
    format!("<t:{}:{style}>", at.timestamp())
}

/// Whole silver with the locale's grouping: `12.450.000` in Italian, `12,450,000` in English.
/// Negative amounts keep their minus sign.
#[must_use]
pub fn silver(amount: Decimal, locale: Locale) -> String {
    let rounded = amount.round();
    let negative = rounded.is_sign_negative() && !rounded.is_zero();
    let digits = rounded.abs().to_i128().unwrap_or_default().to_string();
    let separator = locale.pick('.', ',');
    let mut grouped = String::with_capacity(digits.len() + digits.len() / 3 + 1);
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            grouped.push(separator);
        }
        grouped.push(digit);
    }
    if negative {
        format!("-{grouped}")
    } else {
        grouped
    }
}

/// User-written text made safe for markdown, on one line, cut to `max` characters.
#[must_use]
pub fn plain(value: &str, max: usize) -> String {
    let one_line = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut: String = if one_line.chars().count() > max {
        let mut kept: String = one_line.chars().take(max.saturating_sub(1)).collect();
        kept.push('…');
        kept
    } else {
        one_line
    };
    let mut escaped = String::with_capacity(cut.len());
    for character in cut.chars() {
        if matches!(
            character,
            '\\' | '*' | '_' | '`' | '~' | '|' | '>' | '#' | '[' | ']'
        ) {
            escaped.push('\\');
        }
        escaped.push(character);
    }
    escaped
}

/// A decimal from a JSON number or a numeric string (`rust_decimal` serialises as a string).
#[must_use]
pub fn decimal_from_json(value: &Value) -> Option<Decimal> {
    match value {
        Value::String(text) => text.trim().parse().ok(),
        Value::Number(number) => number.as_i64().map(Decimal::from).or_else(|| {
            number
                .as_f64()
                .and_then(|float| Decimal::try_from(float).ok())
        }),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silver_groups_by_locale_and_rounds() {
        let amount = Decimal::new(1_245_000_049, 2); // 12,450,000.49
        assert_eq!(silver(amount, Locale::It), "12.450.000");
        assert_eq!(silver(amount, Locale::En), "12,450,000");
        assert_eq!(silver(Decimal::from(999), Locale::En), "999");
        assert_eq!(silver(Decimal::from(-2_000_000), Locale::It), "-2.000.000");
        assert_eq!(silver(Decimal::ZERO, Locale::It), "0");
    }

    #[test]
    fn header_follows_the_kit_and_drops_an_empty_brand() {
        assert_eq!(
            header("Iron Wolves", "Bank", &["Request #4"]),
            "-# ⚔ Iron Wolves · Bank · Request #4"
        );
        assert_eq!(header(" ", "Bank", &[]), "-# ⚔ Bank");
    }

    #[test]
    fn locale_follows_the_setting_then_discord() {
        assert_eq!(Locale::from_setting("it"), Some(Locale::It));
        assert_eq!(Locale::from_setting("auto"), None);
        assert_eq!(Locale::from_discord("it"), Locale::It);
        assert_eq!(Locale::from_discord("en-US"), Locale::En);
        assert_eq!(Locale::from_discord("fr"), Locale::En);
    }

    #[test]
    fn plain_escapes_markdown_and_cuts() {
        assert_eq!(plain("**bold**\nnext", 100), "\\*\\*bold\\*\\* next");
        assert_eq!(plain("abcdef", 4), "abc…");
    }

    #[test]
    fn message_always_states_its_mentions() {
        let body = message(vec![text("hi")], &Mentions::default());
        assert_eq!(body["flags"], 32768);
        assert_eq!(
            body["allowed_mentions"],
            json!({ "parse": [], "users": [], "roles": [] })
        );
    }

    #[test]
    fn decimals_parse_from_strings_and_numbers() {
        assert_eq!(
            decimal_from_json(&json!("1540000.00")),
            Some(Decimal::new(154_000_000, 2))
        );
        assert_eq!(decimal_from_json(&json!(42)), Some(Decimal::from(42)));
        assert_eq!(decimal_from_json(&json!(null)), None);
    }
}
