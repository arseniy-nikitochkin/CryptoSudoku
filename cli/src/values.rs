//! Reading and showing the values of the command line: amounts, durations, addresses, times.
//!
//! Amounts are text read into integers: no floating point touches them.

use std::str::FromStr;
use std::time::Duration;

use solana_address::Address;

/// The decimals of SOL.
pub const SOL_DECIMALS: u8 = 9;

/// Reads a decimal number of SOL or whole tokens as base units of an asset with `decimals`.
///
/// Digits, and optionally a point with digits after it. A sign, an exponent, a separator and a
/// number with more decimal places than the asset has are refused, and so is one that does not
/// fit a `u64`. The text is never echoed.
pub fn parse_amount(text: &str, decimals: u8) -> Result<u64, String> {
    let (whole, fraction) = match text.split_once('.') {
        Some((whole, fraction)) => (whole, fraction),
        None => (text, ""),
    };
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
    if !digits(whole) || (text.contains('.') && !digits(fraction)) {
        return Err("an amount is a decimal number such as 0.5, with digits only".into());
    }
    let places = u8::try_from(fraction.len()).unwrap_or(u8::MAX);
    if places > decimals {
        return Err(format!(
            "the amount has more decimal places than the asset, which has {decimals}"
        ));
    }
    let too_big = || "the amount does not fit in 64 bits of base units".to_owned();
    let unit = 10u128
        .checked_pow(u32::from(decimals))
        .ok_or_else(too_big)?;
    let mut value: u128 = 0;
    for digit in whole.bytes() {
        value = value
            .checked_mul(10)
            .and_then(|v| v.checked_add(u128::from(digit - b'0')))
            .ok_or_else(too_big)?;
    }
    value = value.checked_mul(unit).ok_or_else(too_big)?;
    let mut tail: u128 = 0;
    for digit in fraction.bytes() {
        tail = tail * 10 + u128::from(digit - b'0');
    }
    let scale = 10u128
        .checked_pow(u32::from(decimals - places))
        .ok_or_else(too_big)?;
    value = value
        .checked_add(tail.checked_mul(scale).ok_or_else(too_big)?)
        .ok_or_else(too_big)?;
    u64::try_from(value).map_err(|_| too_big())
}

/// An amount in base units as decimal text, with no trailing zeros: `1500000` of 6 decimals is
/// `1.5`.
pub fn format_amount(value: u64, decimals: u8) -> String {
    let digits = value.to_string();
    let decimals = usize::from(decimals);
    if decimals == 0 {
        return digits;
    }
    let padded = format!("{digits:0>width$}", width = decimals + 1);
    let split = padded.len() - decimals;
    let (whole, fraction) = padded.split_at(split);
    let fraction = fraction.trim_end_matches('0');
    if fraction.is_empty() {
        whole.to_owned()
    } else {
        format!("{whole}.{fraction}")
    }
}

/// What an amount is counted in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Units {
    /// SOL.
    Sol,
    /// Whole tokens of a mint with these decimals.
    Token(u8),
    /// A token whose decimals could not be read.
    Unknown,
}

impl Units {
    /// `0.001 SOL`, `1.5 tokens`, or `1500000 base units`.
    pub fn show(self, amount: u64) -> String {
        match self {
            Self::Sol => format!("{} SOL", format_amount(amount, SOL_DECIMALS)),
            Self::Token(decimals) => {
                let text = format_amount(amount, decimals);
                let unit = if text == "1" { "token" } else { "tokens" };
                format!("{text} {unit}")
            }
            Self::Unknown => format!("{amount} base units"),
        }
    }
}

/// Lamports as SOL.
pub fn sol(lamports: u64) -> String {
    Units::Sol.show(lamports)
}

/// Reads a duration: a whole number and one unit, `s`, `m`, `h` or `d`.
pub fn parse_duration(text: &str) -> Result<Duration, String> {
    let bad = || "a duration is a whole number and a unit: 90s, 30m, 2h or 7d".to_owned();
    let unit = text.chars().last().ok_or_else(bad)?;
    let factor: u64 = match unit {
        's' => 1,
        'm' => 60,
        'h' => 3_600,
        'd' => 86_400,
        _ => return Err(bad()),
    };
    let number = &text[..text.len() - 1];
    if number.is_empty() || !number.bytes().all(|b| b.is_ascii_digit()) {
        return Err(bad());
    }
    let number: u64 = number
        .parse()
        .map_err(|_| "the duration is too long".to_owned())?;
    let seconds = number
        .checked_mul(factor)
        .ok_or_else(|| "the duration is too long".to_owned())?;
    Ok(Duration::from_secs(seconds))
}

/// Reads an address, without echoing it.
pub fn parse_address(text: &str, what: &str) -> Result<Address, String> {
    Address::from_str(text.trim()).map_err(|_| format!("{what} is not a Solana address"))
}

/// Reads 64 hexadecimal digits as a commitment.
pub fn parse_commitment(text: &str) -> Result<[u8; 32], String> {
    let bad = || "a commitment is 64 hexadecimal digits".to_owned();
    if text.len() != 64 || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(bad());
    }
    let mut out = [0u8; 32];
    for (byte, pair) in out.iter_mut().zip(text.as_bytes().chunks(2)) {
        let pair = std::str::from_utf8(pair).map_err(|_| bad())?;
        *byte = u8::from_str_radix(pair, 16).map_err(|_| bad())?;
    }
    Ok(out)
}

/// A commitment as lowercase hexadecimal.
pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A unix time as `2026-12-29 14:05:00 UTC`.
pub fn utc(unix: i64) -> String {
    let days = unix.div_euclid(86_400);
    let seconds = unix.rem_euclid(86_400);
    // Days since 1970-01-01 to a civil date (H. Hinnant's algorithm), in wide integers.
    let z = i128::from(days) + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    let year = year_of_era + era * 400 + i128::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02} UTC",
        seconds / 3_600,
        seconds % 3_600 / 60,
        seconds % 60
    )
}
