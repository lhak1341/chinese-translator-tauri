//! The pattern dictionaries, and every place a pattern fits a text.
//!
//! A pattern is fixed text with variables in it: X, Y and Z, and # for a number. Which characters
//! are variables is pinned by `test-fixtures/pattern-variable-parity.json`, which today's engine runs
//! too.

use std::cmp::Reverse;
use std::collections::{BTreeSet, HashMap, HashSet};

use serde_json::{Map, Value};

use super::dictionaries::{self, Dictionaries, Entry};
use super::explain::{ReadingScore, ReadingScores, Step};
use super::numbers;
use super::pieces::{is_han, Piece, PieceKind};
use super::split::{self, Candidate, Wording};
use super::Kind;

pub const PATTERNS: &str = "patterns";
/// The variable only a number fills. In a translation, #o is its ordinal reading.
pub const NUMBER: char = '#';
/// The type a variable's list is checked against when an entry has none.
const UNTYPED: &str = "unknown";
/// The type of a pattern inside another when it names none.
const UNTYPED_PATTERN: &str = "structural_pattern";

/// Whether the character at `at` stands for a variable. X, Y or Z beside a lowercase letter belongs
/// to a word (Xích).
pub fn is_variable(text: &[char], at: usize) -> bool {
    let is_lowercase = |c: &char| c.is_lowercase();
    match text[at] {
        NUMBER => true,
        'X' | 'Y' | 'Z' => {
            !(at > 0 && is_lowercase(&text[at - 1])) && !text.get(at + 1).is_some_and(is_lowercase)
        }
        _ => false,
    }
}

#[derive(Debug)]
pub struct Pattern {
    pub entry: Entry,
    parts: Vec<Part>,
    /// Its place in `Patterns`.
    place: usize,
    /// The types each letter takes; a letter that is not here takes any.
    allowed: HashMap<String, Vec<String>>,
}

#[derive(Debug)]
enum Part {
    Fixed(String),
    Variable(char),
}

impl Pattern {
    fn new(entry: Entry, value: &Value) -> Self {
        let key: Vec<char> = entry.key.chars().collect();
        let mut parts = vec![];
        for (at, &character) in key.iter().enumerate() {
            if is_variable(&key, at) {
                parts.push(Part::Variable(character));
            } else if let Some(Part::Fixed(text)) = parts.last_mut() {
                text.push(character);
            } else {
                parts.push(Part::Fixed(character.to_string()));
            }
        }
        let allowed = value.get("allowedVariableTypes");
        let allowed = allowed.and_then(|types| serde_json::from_value(types.clone()).ok());
        Pattern { entry, parts, place: 0, allowed: allowed.unwrap_or_default() }
    }

    /// The Han characters it spells out, one text per stretch between variables, letters or digits.
    pub fn fixed_text(&self) -> impl Iterator<Item = &str> {
        let fixed = self.parts.iter().filter_map(|part| match part {
            Part::Fixed(text) => Some(text),
            Part::Variable(_) => None,
        });
        fixed.flat_map(|text| text.split(|c| !is_han(c))).filter(|text| !text.is_empty())
    }

    fn takes(&self, letter: char, word: &Word) -> bool {
        let is_number = word.kind == Kind::Number;
        if letter == NUMBER || is_number {
            return letter == NUMBER && is_number;
        }
        let allowed = self.allowed.get(letter.encode_utf8(&mut [0; 4]) as &str);
        allowed.is_none_or(|types| types.iter().any(|t| t == word.semantic_type.unwrap_or(UNTYPED)))
    }

    /// Whether this is a title (`X先生`): one variable, then fixed text without 的 or 地, and a
    /// translation that starts with the variable too.
    fn is_title(&self) -> bool {
        let [Part::Variable(letter), Part::Fixed(text)] = &self.parts[..] else {
            return false;
        };
        let translation: Vec<char> = self.entry.translation.chars().take(2).collect();
        !text.contains(['的', '地'])
            && translation.first() == Some(letter)
            && is_variable(&translation, 0)
    }

    fn rank_with(&self, fillings: &[(Filling, &Word)]) -> Rank {
        let ranks = || fillings.iter().map(|(_, word)| &word.rank);
        let fixed = self.parts.iter().map(|part| match part {
            Part::Fixed(text) => text.chars().count(),
            Part::Variable(_) => 0,
        });
        let holds_pattern = fillings
            .iter()
            .any(|(_, word)| word.kind == Kind::Pattern && !is_fixed(&word.wording));
        Rank {
            entries: 1 + ranks().map(|rank| rank.entries).sum::<usize>(),
            spelled_out: Reverse(
                fixed.sum::<usize>() + ranks().map(|rank| rank.spelled_out.0).sum::<usize>(),
            ),
            title_wraps_pattern: holds_pattern && self.is_title(),
            starts_fixed: matches!(self.parts.first(), Some(Part::Fixed(_))),
            variables: Reverse(fillings.len()),
            place: self.place,
            inside: ranks().cloned().collect(),
        }
    }

    /// The type this pattern has inside another: its own, or with `$X` that of what fills X.
    fn type_with<'a>(&'a self, fillings: &[(Filling<'a>, &Word<'a>)]) -> Option<&'a str> {
        let own = self.entry.semantic_type.as_deref();
        let resolved = match own.and_then(|own| own.strip_prefix('$')) {
            Some(letter) => fillings
                .iter()
                .find(|(filling, _)| letter.chars().eq([filling.letter]))
                .and_then(|(_, word)| word.semantic_type),
            None => own,
        };
        resolved.or(Some(UNTYPED_PATTERN))
    }
}

/// The fixed text of every pattern there is, active or not, whose key is `wanted`.
pub fn fixed_text_of(
    dictionaries: &Map<String, Value>,
    wanted: impl Fn(&str) -> bool,
) -> BTreeSet<String> {
    let ids = dictionaries.keys().filter(|id| id.starts_with(PATTERNS));
    let patterns = ids.flat_map(|id| dictionaries::entries(dictionaries, id));
    patterns
        .filter(|(entry, _)| wanted(&entry.key))
        .map(|(entry, value)| Pattern::new(entry, value))
        .flat_map(|pattern| pattern.fixed_text().map(str::to_string).collect::<Vec<_>>())
        .collect()
}

/// Every active pattern, found by the fixed text it can be recognised by.
pub struct Patterns {
    /// By dictionary, the one that wins first, then by key, as serde_json's `Map` sorts them.
    /// Readings that tie keep this order.
    all: Vec<Pattern>,
    /// Patterns that start with fixed text, by its first character.
    by_start: HashMap<char, Vec<usize>>,
    /// Patterns that start with one variable, by the first character after it.
    by_second: HashMap<char, Vec<usize>>,
    /// Patterns that start with two variables, or are one variable.
    others: Vec<usize>,
}

impl Patterns {
    /// Reads the root patterns and those paired with an active name dictionary by their name
    /// (`patterns-f_X` with `properNouns-f_X`). For the same key the book's own wins, then general
    /// ones, then the root; between two of a rank, the later in `active`. Today's engine has the same
    /// order (`FictionDictionaryFilter.ts`).
    pub fn new(dictionaries: &Map<String, Value>, active: &[&str]) -> Self {
        let mut paired: Vec<(u8, String)> =
            active.iter().rev().filter_map(|id| dictionaries::paired_patterns(id)).collect();
        paired.sort_by_key(|(rank, _)| *rank); // Stable, so the order above decides.
        let mut patterns = Patterns {
            all: vec![],
            by_start: HashMap::new(),
            by_second: HashMap::new(),
            others: vec![],
        };
        let mut read = HashSet::new();
        for id in paired.iter().map(|(_, id)| id.as_str()).chain([PATTERNS]) {
            for (entry, value) in dictionaries::entries(dictionaries, id) {
                if read.insert(entry.key.clone()) {
                    patterns.add(Pattern::new(entry, value));
                }
            }
        }
        patterns
    }

    fn add(&mut self, mut pattern: Pattern) {
        pattern.place = self.all.len();
        let first = |text: &String| text.chars().next().expect("fixed text is never empty");
        let place = match &pattern.parts[..] {
            [Part::Fixed(text), ..] => self.by_start.entry(first(text)).or_default(),
            [_, Part::Fixed(text), ..] => self.by_second.entry(first(text)).or_default(),
            _ => &mut self.others,
        };
        place.push(pattern.place);
        self.all.push(pattern);
    }
}

/// A pattern and what fills its variables.
#[derive(Debug, Clone)]
pub struct Match<'a> {
    pub pattern: &'a Pattern,
    /// In the order of the text.
    pub fillings: Vec<Filling<'a>>,
}

#[derive(Debug, Clone)]
pub struct Filling<'a> {
    pub letter: char,
    /// The pattern's source text before this variable.
    pub before: &'a str,
    pub source: &'a str,
    pub wording: Wording<'a>,
}

/// Something that can fill a variable.
struct Word<'a> {
    kind: Kind,
    wording: Wording<'a>,
    /// The piece after its last.
    next: usize,
    semantic_type: Option<&'a str>,
    rank: Rank,
}

/// Which of two readings of the same text wins: the lower one. The fields are the steps of spec
/// #153, section 2, in order, then the fixed order for a tie, so the first that differs decides.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct Rank {
    /// How many entries it is made of: a pattern and each word inside it count one.
    entries: usize,
    /// How many characters its patterns spell out.
    spelled_out: Reverse<usize>,
    /// Whether a title is around a pattern with variables, so away from its name (`尊敬的战士` +
    /// `先生`).
    title_wraps_pattern: bool,
    /// Whether its outer pattern starts with fixed text. One that starts with a variable goes
    /// outside (`X的Y` around `这种X`).
    starts_fixed: bool,
    /// How many variables its outer pattern has.
    variables: Reverse<usize>,
    /// The place of its outer pattern in `Patterns`.
    place: usize,
    /// What fills each variable, in the order of the text: a word comes before a pattern.
    inside: Vec<Rank>,
}

impl Rank {
    /// A name, a phrase or a number: one entry, and no pattern.
    const WORD: Rank = Rank {
        entries: 1,
        spelled_out: Reverse(0),
        title_wraps_pattern: false,
        starts_fixed: false,
        variables: Reverse(0),
        place: 0,
        inside: vec![],
    };

    fn score(&self) -> ReadingScore {
        ReadingScore { entries: self.entries, spelled_out: self.spelled_out.0 }
    }

    /// The step that decides between two readings of the same text: the first field that differs.
    fn decided_by(&self, other: &Rank) -> Step {
        // Every field by name, so that a new one does not compile until it has its step.
        let Rank {
            entries,
            spelled_out,
            title_wraps_pattern,
            starts_fixed,
            variables,
            place: _,
            inside: _,
        } = self;
        if *entries != other.entries {
            Step::FewerEntries
        } else if *spelled_out != other.spelled_out {
            Step::SpelledOut
        } else if *title_wraps_pattern != other.title_wraps_pattern {
            Step::TitleNextToName
        } else if *starts_fixed != other.starts_fixed {
            Step::VariableFirst
        } else if *variables != other.variables {
            Step::MoreVariables
        } else {
            Step::FixedOrder
        }
    }
}

/// A reading that another of the same text beat.
pub struct LostReading<'a> {
    pub at: usize,
    /// The piece after its last.
    pub next: usize,
    pub lost: Wording<'a>,
    pub won: Wording<'a>,
    pub scores: ReadingScores,
    pub step: Step,
}

impl<'a> LostReading<'a> {
    fn new(at: usize, lost: Word<'a>, won: &Word<'a>) -> Self {
        let mut step = lost.rank.decided_by(&won.rank);
        if step == Step::FixedOrder && fills_the_same(&lost.wording, &won.wording) {
            // One pattern over the same variables: a step decided inside one of them.
            let mut inside = lost.rank.inside.iter().zip(&won.rank.inside);
            if let Some((lost, won)) = inside.find(|(lost, won)| lost != won) {
                step = lost.decided_by(won);
            }
        }
        let scores = ReadingScores { lost: lost.rank.score(), won: won.rank.score() };
        LostReading { at, next: lost.next, lost: lost.wording, won: won.wording.clone(), scores, step }
    }
}

/// Whether two readings are of one pattern, with the same text for each variable.
fn fills_the_same(one: &Wording, other: &Wording) -> bool {
    let (Wording::Pattern(one), Wording::Pattern(other)) = (one, other) else {
        return false;
    };
    let places = |found: &Match| -> Vec<(usize, usize)> {
        found.fillings.iter().map(|f| (f.before.len(), f.source.len())).collect()
    };
    one.pattern.place == other.pattern.place && places(one) == places(other)
}

/// The patterns that start at each piece: the best reading of each stretch of text they fit. The
/// others go to `lost`, when it is there.
pub fn find<'a>(
    text: &'a str,
    pieces: &[Piece],
    dictionaries: &'a Dictionaries,
    mut lost: Option<&mut Vec<LostReading<'a>>>,
) -> Vec<Vec<Candidate<'a>>> {
    let patterns = &dictionaries.patterns;
    if patterns.all.is_empty() {
        return pieces.iter().map(|_| vec![]).collect();
    }
    let words = (0..pieces.len()).map(|at| words_at(text, pieces, at, dictionaries)).collect();
    let mut search = Search { text, pieces, patterns, words };
    // A pattern inside another holds words only, so one level is the most there can be.
    let inner: Vec<_> = (0..pieces.len())
        // What loses here loses again below, where every pattern is tried on the same text.
        .map(|at| search.patterns_at(at, |pattern| pattern.entry.fills_variables, false).best)
        .collect();
    for (words, inner) in search.words.iter_mut().zip(inner) {
        // For the same text a pattern without variables comes before a name, and the first of two
        // equals wins.
        let (fixed, filled): (Vec<_>, Vec<_>) = 
            inner.into_iter().partition(|word| is_fixed(&word.wording));
        words.splice(0..0, fixed);
        words.extend(filled);
    }

    (0..pieces.len())
        .map(|at| {
            let found = search.patterns_at(at, |_| true, lost.is_some());
            let mut kept = Kept { best: vec![], lost: found.lost };
            for reading in found.best {
                kept.keep(reading, |_, _| true);
            }
            if let Some(lost) = &mut lost {
                for reading in kept.lost.into_iter().flatten() {
                    let won = kept.best.iter().find(|best| best.next == reading.next);
                    let won = won.expect("a reading loses only to one of the same text");
                    lost.push(LostReading::new(at, reading, won));
                }
            }
            kept.best
                .into_iter()
                .map(|Word { wording, next, .. }| Candidate { kind: Kind::Pattern, wording, next })
                .collect()
        })
        .collect()
}

/// Whether this is a pattern without variables.
pub fn is_fixed(wording: &Wording) -> bool {
    matches!(wording, Wording::Pattern(found) if found.fillings.is_empty())
}

/// The readings that are best so far.
struct Kept<'a> {
    best: Vec<Word<'a>>,
    /// Those that one of the best beat; `None` when nobody asks.
    lost: Option<Vec<Word<'a>>>,
}

impl<'a> Kept<'a> {
    /// Adds a reading, or lets it take the place of one of the same text and sort that ranks after it.
    /// A pattern without variables is one entry, so it wins. Of two equals, which differ only in the
    /// words that fill the same patterns, the first stays.
    fn keep(&mut self, new: Word<'a>, same_sort: impl Fn(&Word, &Word) -> bool) {
        let same = |old: &&mut Word| old.next == new.next && same_sort(old, &new);
        let beaten = match self.best.iter_mut().find(same) {
            Some(old) if new.rank < old.rank => std::mem::replace(old, new),
            Some(_) => new,
            None => return self.best.push(new),
        };
        if let Some(lost) = &mut self.lost {
            lost.push(beaten);
        }
    }
}

/// The names, phrases and numbers that start at a piece and can fill a variable. Every active name
/// can. A phrase can when its entry says so and no name has the same text, whatever their types.
/// Neither reads through a space here, as it does by itself: 第3章 鱼汤 holds 第#章, not 章鱼.
fn words_at<'a>(
    text: &'a str,
    pieces: &[Piece],
    at: usize,
    dictionaries: &'a Dictionaries,
) -> Vec<Word<'a>> {
    let word = |kind, (entry, next): (&'a Entry, usize), semantic_type| Word {
        kind,
        wording: Wording::Entry(entry),
        next,
        semantic_type,
        rank: Rank::WORD,
    };
    let is_unbroken = |(_, next): &(&Entry, usize)| {
        !pieces[at..*next].iter().any(|piece| matches!(piece.kind, PieceKind::Space))
    };
    let mut words: Vec<Word> = split::names_at(text, pieces, at, dictionaries)
        .into_iter()
        .filter(is_unbroken)
        .map(|found| word(Kind::Name, found, found.0.semantic_type.as_deref()))
        .collect();
    for found in split::phrases_at(text, pieces, at, dictionaries).into_iter().filter(is_unbroken) {
        if found.0.fills_variables && !words.iter().any(|name| name.next == found.1) {
            let semantic_type = found.0.semantic_type.as_deref().or(Some("concept"));
            words.push(word(Kind::Phrase, found, semantic_type));
        }
    }
    words.extend(numerals_at(text, pieces, at).into_iter().map(|(number, next)| Word {
        kind: Kind::Number,
        wording: Wording::Number(number),
        next,
        semantic_type: None,
        rank: Rank::WORD,
    }));
    words
}

/// The numbers that can fill # from a piece on: a run of digits, or Han numerals.
fn numerals_at(text: &str, pieces: &[Piece], at: usize) -> Vec<(String, usize)> {
    let first = &text[pieces[at].start..pieces[at].end];
    if first.starts_with(|c: char| c.is_ascii_digit()) {
        return vec![(first.to_string(), at + 1)];
    }
    let numerals = pieces[at..].iter().take(numbers::LONGEST_IN_PATTERN).take_while(
        |piece| matches!(piece.kind, PieceKind::Han(character) if numbers::is_numeral(character)),
    );
    numerals
        .enumerate()
        .filter_map(|(i, last)| {
            Some((numbers::in_pattern(&text[pieces[at].start..last.end])?, at + i + 1))
        })
        .collect()
}

struct Search<'a, 'p> {
    text: &'a str,
    pieces: &'p [Piece<'p>],
    patterns: &'a Patterns,
    /// What can fill a variable from each piece on.
    words: Vec<Vec<Word<'a>>>,
}

impl<'a> Search<'a, '_> {
    /// Every pattern that starts at a piece: the best reading for each stretch and type.
    fn patterns_at(&self, at: usize, wanted: fn(&Pattern) -> bool, notes_lost: bool) -> Kept<'a> {
        let mut possible = self.patterns.others.clone();
        possible.extend(self.starting_with(&self.patterns.by_start, at));
        for word in &self.words[at] {
            possible.extend(self.starting_with(&self.patterns.by_second, self.skip_space(word.next)));
        }
        // The patterns are tried in one order, so which of two equals wins never varies.
        possible.sort_unstable();
        possible.dedup();

        let mut found = Kept { best: vec![], lost: notes_lost.then(Vec::new) };
        for pattern in possible.into_iter().map(|index| &self.patterns.all[index]) {
            if wanted(pattern) {
                self.read(pattern, at, &pattern.parts, at, &mut vec![], &mut found);
            }
        }
        found
    }

    fn starting_with<'i>(&self, index: &'i HashMap<char, Vec<usize>>, at: usize) -> &'i [usize] {
        let first = self.pieces.get(at).and_then(|piece| self.text[piece.start..].chars().next());
        first.and_then(|first| index.get(&first)).map_or(&[], Vec::as_slice)
    }

    fn skip_space(&self, at: usize) -> usize {
        at + usize::from(matches!(self.pieces.get(at), Some(Piece { kind: PieceKind::Space, .. })))
    }

    /// Reads the parts that are left from a piece on, trying every word for each variable, and adds
    /// what fits to `found`. Fixed text reads through a space, but a variable does not start after
    /// one: no word starts with a space.
    fn read<'s>(
        &'s self,
        pattern: &'a Pattern,
        start: usize,
        parts: &[Part],
        at: usize,
        fillings: &mut Vec<(Filling<'a>, &'s Word<'a>)>,
        found: &mut Kept<'a>,
    ) {
        let Some((part, rest)) = parts.split_first() else {
            let new = Word {
                kind: Kind::Pattern,
                next: at,
                semantic_type: pattern.type_with(fillings),
                rank: pattern.rank_with(fillings),
                wording: Wording::Pattern(Match {
                    pattern,
                    fillings: fillings.iter().map(|(filling, _)| filling.clone()).collect(),
                }),
            };
            found.keep(new, |a, b| a.semantic_type == b.semantic_type);
            return;
        };
        match part {
            Part::Fixed(fixed) => {
                if let Some(next) = self.read_fixed(fixed, at) {
                    self.read(pattern, start, rest, next, fillings, found);
                }
            }
            &Part::Variable(letter) => {
                for word in self.words.get(at).into_iter().flatten() {
                    let source = &self.text[self.pieces[at].start..self.pieces[word.next - 1].end];
                    // A letter used twice stands for the same text.
                    let differs = |(other, _): &(Filling, &Word)| {
                        other.letter == letter && other.source != source
                    };
                    if !pattern.takes(letter, word)
                        || self.is_outranked(pattern, letter, at, word)
                        || fillings.iter().any(differs)
                    {
                        continue;
                    }
                    let before = &self.text[self.pieces[start].start..self.pieces[at].start];
                    let wording = word.wording.clone();
                    fillings.push((Filling { letter, before, source, wording }, word));
                    self.read(pattern, start, rest, word.next, fillings, found);
                    fillings.pop();
                }
            }
        }
    }

    /// Whether a phrase gives way to a pattern of the same text that the variable takes too. The
    /// other ranks need no check: a name hides a phrase in `words_at`, and is fewer entries than a
    /// pattern with variables.
    fn is_outranked(&self, pattern: &Pattern, letter: char, at: usize, word: &Word) -> bool {
        word.kind == Kind::Phrase
            && self.words[at].iter().any(|other| {
                other.kind == Kind::Pattern
                    && other.next == word.next
                    && pattern.takes(letter, other)
            })
    }

    /// The piece after fixed text that starts at a piece; `None` when the text there is another.
    fn read_fixed(&self, mut fixed: &str, mut at: usize) -> Option<usize> {
        while !fixed.is_empty() {
            at = self.skip_space(at);
            let piece = self.pieces.get(at)?;
            if !split::in_phrase(piece.kind) {
                return None;
            }
            fixed = fixed.strip_prefix(&self.text[piece.start..piece.end])?;
            at += 1;
        }
        Some(at)
    }
}
