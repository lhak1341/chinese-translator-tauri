//! Converts Han numerals to digits: the one source of a translation that is not a dictionary entry.
//!
//! What converts is pinned by `test-fixtures/number-parity.json`, which today's engine
//! (`NumberProcessor.js`) runs too; a rule changes there first. A rule of this engine alone is pinned
//! by a case with a `today` block in `src/test/fixtures/engine-cases.json`.

use std::sync::LazyLock;

use regex::Regex;

/// The longest text read as one number, in characters, as in `findLongestNumberMatch` of
/// `NumberProcessor.js`. Only a percentage with many decimals could be longer.
pub const LONGEST: usize = 21;

/// Every character a number can hold.
const NUMERALS: &str = "零一二两三四五六七八九十百千万分之点年";

pub fn is_numeral(character: char) -> bool {
    NUMERALS.contains(character)
}

/// Whole numbers. 两 never ends one: there it is the tael (五百二十两, 十两). Ranges are matched before
/// these, by `convert`, and can still end in it.
static WHOLE: LazyLock<Regex> = LazyLock::new(|| {
    shape(
        "D千(?:零D十U?|零十U?|零U|D百零U|D百(?:U?十)?U?|D十U?|十U?|U)?\
         |D百零U|D百(?:D十U?|十U|U)?|D十U?|十U",
    )
});
/// What may follow 百分之, before a decimal part.
static PERCENTAGE: LazyLock<Regex> =
    LazyLock::new(|| {
        shape("D千(?:D百(?:U?十)?U?|D十U?|十U?|U)?|D百(?:U?十)?U?|百|D十U?|十U?|D")
    });

/// A pattern for a whole text, with D for a digit and U for a digit other than 两.
fn shape(pattern: &str) -> Regex {
    let pattern = pattern.replace('D', "[一二两三四五六七八九]").replace('U', "[一二三四五六七八九]");
    Regex::new(&format!("^(?:{pattern})$")).expect("a number shape is a valid pattern")
}

/// The number that is exactly `text`, written as the translation has it; `None` when it is not one.
/// A digit by itself is not one, nor is 十: phrases and characters read those.
pub fn convert(text: &str) -> Option<String> {
    let characters: Vec<char> = text.chars().collect();
    match characters[..] {
        [a, b, c, d, '年'] => {
            let mut year = 0;
            for character in [a, b, c, d] {
                year = year * 10 + if character == '零' { 0 } else { digit(character)? };
            }
            Some(format!("năm {year}"))
        }
        [thousands, '千', '万'] => Some(with_commas(digit(thousands)? * 10_000_000)),
        ['百', '分', '之', a, b, '十'] if digit(a).and(digit(b)).is_some() => {
            range(a, b, 0, 10).map(|range| range + "%")
        }
        ['百', '分', '之', ..] => percentage(text.strip_prefix("百分之")?),
        [a, b, '万'] => range(a, b, 0, 1).map(|range| range + " vạn"),
        [a, b, '千'] => range(a, b, 0, 1).map(|range| range + " ngàn"),
        [a, b, '百'] => range(a, b, 0, 100),
        [hundreds, '百', a, b, '十'] => range(a, b, digit(hundreds)? * 100, 10),
        ['十', a, b] => range(a, b, 10, 1),
        [tens, '十', a, b] if !matches!(tens, '一' | '两') => range(a, b, digit(tens)? * 10, 1),
        [a, b, '十'] if digit(a).and(digit(b)).is_some() => range(a, b, 0, 10),
        _ if WHOLE.is_match(text) => value(text).map(with_commas),
        _ => None,
    }
}

/// Whether a converted number is only digits and commas (520, 2,700): no range, percentage or year.
pub fn is_plain(number: &str) -> bool {
    number.chars().all(|c| c.is_ascii_digit() || c == ',')
}

/// Two digits side by side are a range when the second is larger: 五六十 is 50-60.
fn range(first: char, second: char, base: u32, unit: u32) -> Option<String> {
    let (first, second) = (digit(first)?, digit(second)?);
    (second > first).then(|| format!("{}-{}", base + first * unit, base + second * unit))
}

/// The part after 百分之. Decimals are read one digit at a time.
fn percentage(text: &str) -> Option<String> {
    let (whole, decimals) = match text.split_once('点') {
        Some((whole, decimals)) => (whole, Some(decimals)),
        None => (text, None),
    };
    if !PERCENTAGE.is_match(whole) {
        return None;
    }
    let whole = value(whole)?;
    let Some(decimals) = decimals else {
        return Some(format!("{whole}%"));
    };
    let mut digits = String::new();
    for character in decimals.chars() {
        let value = match character {
            '零' => 0,
            '两' => return None,
            _ => digit(character)?,
        };
        digits += &value.to_string();
    }
    (!digits.is_empty()).then(|| format!("{whole}.{digits}%"))
}

/// The value of a whole number. A last digit right after 千 or 百 counts the next unit down:
/// 三千三 is 3,300 and 三百三 is 330, while 三千零三 is 3,003.
fn value(text: &str) -> Option<u32> {
    let mut total = 0;
    let mut pending = None;
    let mut last_unit = 1;
    for character in text.chars() {
        let unit = match character {
            '千' => 1000,
            '百' => 100,
            '十' => 10,
            '零' => {
                last_unit = 1;
                continue;
            }
            _ => {
                pending = Some(digit(character)?);
                continue;
            }
        };
        total += pending.take().unwrap_or(1) * unit;
        last_unit = unit;
    }
    Some(total + pending.unwrap_or(0) * (last_unit / 10).max(1))
}

fn digit(character: char) -> Option<u32> {
    Some(match character {
        '一' => 1,
        '二' | '两' => 2,
        '三' => 3,
        '四' => 4,
        '五' => 5,
        '六' => 6,
        '七' => 7,
        '八' => 8,
        '九' => 9,
        _ => return None,
    })
}

fn with_commas(number: u32) -> String {
    let digits = number.to_string();
    let mut written = String::new();
    for (at, digit) in digits.chars().enumerate() {
        if at > 0 && (digits.len() - at).is_multiple_of(3) {
            written.push(',');
        }
        written.push(digit);
    }
    written
}

/// The longest numeral that fills a pattern's #, in characters: 七千七百七十七.
pub const LONGEST_IN_PATTERN: usize = 8;

/// 零 to 十 in words, by their value.
const WORDS: [&str; 11] =
    ["không", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín", "mười"];

/// The number a numeral gives a pattern's #: up to ten in words, above that as `convert` has it.
/// Here a single digit is a number too. Percentages and years are not. As `translateNumeral` in
/// `NumberVariable.js`.
pub fn in_pattern(text: &str) -> Option<String> {
    if text.contains(['分', '之', '点', '年']) {
        return None;
    }
    let number = match text {
        "零" => "0".to_string(),
        "十" => "10".to_string(),
        _ => {
            let mut characters = text.chars();
            match (characters.next().and_then(digit), characters.next()) {
                (Some(value), None) => value.to_string(),
                _ => convert(text)?,
            }
        }
    };
    let word = number.parse().ok().and_then(|value: usize| WORDS.get(value));
    Some(word.map_or(number, |word| word.to_string()))
}

/// How a number reads in a rank: Vietnamese has its own words for the first and the fourth.
pub fn ordinal(number: &str) -> &str {
    match number {
        "một" => "nhất",
        "bốn" => "tư",
        _ => number,
    }
}
