//! How often each entry appears in the user's own novels, and what that makes it cost to choose one.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::split::Wording;

/// The word counts, as the derived file holds them (`word_counts.rs`). Text here is only ever a
/// dictionary key or the fixed text of a pattern, never a novel's.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Counts {
    /// Every entry and number counted.
    pub total: u64,
    /// Numbers as a class, whichever they are.
    pub numbers: u64,
    /// Entries, by their text: where every split with the fewest entries has them.
    pub entries: BTreeMap<String, u64>,
    /// Fixed text of patterns that is no entry itself: every place it occurs.
    pub pattern_text: BTreeMap<String, u64>,
}

impl Counts {
    /// What choosing this adds to a split's total: the lower, the likelier. A pattern's is the sum of
    /// its fixed text and what fills each variable.
    pub fn cost(&self, wording: &Wording, source: &str) -> f64 {
        match wording {
            Wording::Entry(entry) | Wording::Tael(entry) => self.cost_of(self.count(&entry.key)),
            Wording::Unchanged => self.cost_of(self.count(source)),
            Wording::Number(_) => self.cost_of(self.count(source).max(self.numbers)),
            Wording::Pattern(found) => {
                let fixed = found.pattern.fixed_text().map(|text| self.cost_of(self.count(text)));
                let fillings = &found.fillings;
                // A letter used twice is one variable.
                let filled = fillings.iter().enumerate().filter(|(at, filling)| {
                    !fillings[..*at].iter().any(|earlier| earlier.letter == filling.letter)
                });
                fixed.sum::<f64>()
                    + filled.map(|(_, f)| self.cost(&f.wording, f.source)).sum::<f64>()
            }
        }
    }

    fn count(&self, text: &str) -> u64 {
        *self.entries.get(text).or_else(|| self.pattern_text.get(text)).unwrap_or(&0)
    }

    /// −ln of the share of all counts. Half is added to every count, so one never seen has a share
    /// too. With nothing counted at all, nothing is likelier than anything else.
    fn cost_of(&self, count: u64) -> f64 {
        if self.total == 0 {
            return 0.0;
        }
        -((count as f64 + 0.5) / self.total as f64).ln()
    }

    /// Gives these texts the counts just made of them, and no other text a new one.
    pub fn replace(&mut self, texts: &BTreeSet<String>, counted: &Counts) {
        for text in texts {
            self.total -= self.entries.remove(text).unwrap_or(0);
            self.pattern_text.remove(text);
        }
        self.add(counted.clone());
    }

    /// Adds another novel's counts to these.
    pub fn add(&mut self, other: Counts) {
        self.total += other.total;
        self.numbers += other.numbers;
        for (text, count) in other.entries {
            *self.entries.entry(text).or_default() += count;
        }
        for (text, count) in other.pattern_text {
            *self.pattern_text.entry(text).or_default() += count;
        }
    }
}
