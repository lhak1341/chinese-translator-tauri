//! Why a text is split and read as it is: every candidate that lost, and the step that decided
//! (spec #153, section 1). It is worked out from the same search as the translation, and only when
//! asked for: a translation never carries it.

use std::collections::HashSet;

use serde::Serialize;

use super::counts::Counts;
use super::dictionaries::Dictionaries;
use super::finish::{unwritten, utf16_len};
use super::nfc::Sent;
use super::pieces::Piece;
use super::split::{self, Candidate, Notes, Total, Wording};
use super::{Kind, Range, Span, Translation};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Explanation {
    /// What the translation request returns for the text.
    pub translation: Translation,
    /// The losing splits, by where they start, the shorter stretch first. Every candidate that covers
    /// another stretch than the chosen entries is in one: the best split that has it. A character
    /// standing alone has none of its own.
    pub splits: Vec<LostSplit>,
    /// The candidates that lost to another for the same text, readings of a pattern included, by
    /// where they start. The one that won may be in a losing split itself.
    pub entries: Vec<LostEntry>,
}

/// Another split of a stretch of the text, up to where it meets the chosen one again.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LostSplit {
    pub source: Range,
    /// Its entries. None has an output: they were never written.
    pub spans: Vec<Span>,
    pub score: Score,
    /// The chosen split's, over the same stretch.
    pub won: Score,
    pub step: Step,
}

/// What a split is compared by: the lower wins, entries first.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Score {
    pub entries: usize,
    /// From the word counts, less where each entry starts in the stretch (the lean to the longer
    /// first word).
    pub words: f64,
}

/// A candidate, and the one of the same text that won.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LostEntry {
    /// Without an output, as is `won`.
    pub entry: Span,
    pub won: Span,
    /// Only between two readings of patterns.
    pub scores: Option<ReadingScores>,
    pub step: Step,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ReadingScores {
    pub lost: ReadingScore,
    pub won: ReadingScore,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingScore {
    /// The patterns, and each word inside them.
    pub entries: usize,
    /// How many characters the patterns spell out.
    pub spelled_out: usize,
}

/// The step that decided (spec #153, section 2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Step {
    /// Between splits, and between readings, which count the words inside a pattern too.
    FewerEntries,
    /// Between splits: word counts, with the lean to the longer first word.
    WordCounts,
    /// Between splits that are still tied.
    LongerFirstEntry,
    /// For the same text: a pattern without variables, a name, a pattern with variables, a number, a
    /// phrase, a single character.
    KindOrder,
    /// Between readings: more characters spelled out by the patterns.
    SpelledOut,
    /// Between readings: a title stays next to its name.
    TitleNextToName,
    /// Between readings: a pattern that starts with a variable goes outside.
    VariableFirst,
    /// Between readings: more variables goes outside.
    MoreVariables,
    /// Between readings that are still tied.
    FixedOrder,
}

/// One way on from a piece: a candidate, or `None` for the piece by itself.
struct Way<'a> {
    at: usize,
    next: usize,
    candidate: Option<Candidate<'a>>,
}

struct Explainer<'a, 't> {
    text: &'a str,
    sent: &'t Sent<'a>,
    pieces: &'t [Piece<'a>],
    dictionaries: &'a Dictionaries,
    counts: &'t Counts,
    /// Where each piece starts, and the text ends, in UTF-16 units.
    places: Vec<usize>,
}

/// Every candidate that lost, given what the search noted. `first` starts the best split from each
/// piece on, as `split::search` left it.
pub fn losers<'a>(
    text: &'a str,
    sent: &Sent<'a>,
    pieces: &[Piece<'a>],
    dictionaries: &'a Dictionaries,
    counts: &Counts,
    first: &[Option<Candidate<'a>>],
    notes: Notes<'a>,
) -> (Vec<LostSplit>, Vec<LostEntry>) {
    let mut places = vec![0];
    for piece in pieces {
        places.push(places[places.len() - 1] + utf16_len(&text[piece.start..piece.end]));
    }
    let explainer = Explainer { text, sent, pieces, dictionaries, counts, places };

    let mut entries: Vec<LostEntry> = notes
        .readings
        .into_iter()
        .map(|reading| LostEntry {
            entry: explainer.span(reading.at, reading.next, Kind::Pattern, &reading.lost),
            won: explainer.span(reading.at, reading.next, Kind::Pattern, &reading.won),
            scores: Some(reading.scores),
            step: reading.step,
        })
        .collect();
    let mut ways = vec![];
    for (at, candidates) in notes.candidates.into_iter().enumerate() {
        ways.extend(explainer.ways_from(at, candidates, &mut entries));
    }
    entries.sort_by_key(|lost| (lost.entry.source.start, lost.entry.source.end)); // Stable.
    (explainer.lost_splits(&ways, first), entries)
}

impl<'a> Explainer<'a, '_> {
    /// The ways on from a piece, one for each stretch of text. A candidate that gives way to another
    /// of the same text goes to `lost`.
    fn ways_from(
        &self,
        at: usize,
        candidates: Vec<Candidate<'a>>,
        lost: &mut Vec<LostEntry>,
    ) -> Vec<Way<'a>> {
        let mut ways: Vec<Way> = vec![];
        let mut lose = |won: &Candidate, kind, wording: &Wording| {
            lost.push(LostEntry {
                entry: self.span(at, won.next, kind, wording),
                won: self.span(at, won.next, won.kind, &won.wording),
                scores: None,
                step: Step::KindOrder,
            });
        };
        for candidate in candidates {
            // They come in the order that decides, side by side for the same text.
            if let Some(Way { candidate: Some(won), .. }) =
                ways.last().filter(|way| way.next == candidate.next)
            {
                lose(won, candidate.kind, &candidate.wording);
                continue;
            }
            ways.push(Way { at, next: candidate.next, candidate: Some(candidate) });
        }
        // The piece by itself is the last candidate for its text. A mark is no entry, so it does not
        // give way to a name that is that mark: the two are in different splits.
        let piece = &self.pieces[at];
        let same_text = ways.first().filter(|way| way.next == at + 1);
        match same_text.and_then(|way| way.candidate.as_ref()) {
            Some(won) if split::is_entry_alone(piece.kind) => {
                let alone = split::alone(self.text, piece, self.dictionaries);
                if alone.wording.entry().is_some() {
                    lose(won, alone.kind, &alone.wording);
                }
            }
            _ => ways.push(Way { at, next: at + 1, candidate: None }),
        }
        ways
    }

    /// For each candidate that is not in the chosen split, the best split that has it.
    fn lost_splits(&self, ways: &[Way<'a>], first: &[Option<Candidate<'a>>]) -> Vec<LostSplit> {
        // The way the best split from each piece on starts with.
        let mut best_from = vec![0; self.pieces.len()];
        // The way the best split up to each piece ends with, and its total.
        let mut best_to: Vec<Option<(Total, usize)>> = vec![None; self.pieces.len() + 1];
        for (index, way) in ways.iter().enumerate() {
            let chosen = first[way.at].as_ref();
            if way.candidate.is_some() == chosen.is_some()
                && chosen.is_none_or(|chosen| chosen.next == way.next)
            {
                best_from[way.at] = index;
            }
            let before = best_to[way.at].map_or(Total::default(), |(total, _)| total);
            let total = self.add(way, before);
            if best_to[way.next].is_none_or(|(least, _)| total.compare(&least).is_lt()) {
                best_to[way.next] = Some((total, index));
            }
        }
        // The way of the chosen split that ends at each piece. Its entries meet there, and at the start.
        let mut chosen_to: Vec<Option<usize>> = vec![None; self.pieces.len() + 1];
        let mut at = 0;
        while at < self.pieces.len() {
            let way = best_from[at];
            at = ways[way].next;
            chosen_to[at] = Some(way);
        }
        let meets = |at: usize| at == 0 || chosen_to[at].is_some();

        let mut lost = vec![];
        let mut seen = HashSet::new();
        for (index, way) in ways.iter().enumerate() {
            let is_chosen = meets(way.at) && best_from[way.at] == index;
            if is_chosen || way.candidate.is_none() {
                continue;
            }
            let mut split = vec![index];
            let mut start = way.at;
            while !meets(start) {
                let (_, before) = best_to[start].expect("every piece can be reached");
                split.insert(0, before);
                start = ways[before].at;
            }
            let end = self.follow(ways, &best_from, way.next, meets, &mut split);
            let mut chosen = vec![];
            self.follow(ways, &best_from, start, |at| at == end, &mut chosen);
            if seen.insert(split.clone()) {
                lost.push(self.lost_split(ways, chosen_to[start], &split, &chosen));
            }
        }
        lost.sort_by_key(|lost| (lost.source.start, lost.source.end)); // Stable.
        lost
    }

    /// Adds the best split from a piece on, up to the first place that ends it, which it returns.
    fn follow(
        &self,
        ways: &[Way],
        best_from: &[usize],
        mut at: usize,
        ends: impl Fn(usize) -> bool,
        split: &mut Vec<usize>,
    ) -> usize {
        while !ends(at) {
            split.push(best_from[at]);
            at = ways[best_from[at]].next;
        }
        at
    }

    /// `before` is the way that ends where both splits start.
    fn lost_split(
        &self,
        ways: &[Way<'a>],
        mut before: Option<usize>,
        split: &[usize],
        chosen: &[usize],
    ) -> LostSplit {
        let total = |split: &[usize]| {
            split.iter().fold(Total::default(), |total, &way| self.add(&ways[way], total))
        };
        let (own, won) = (total(split), total(chosen));
        let mut spans: Vec<Span> = vec![];
        for &way in split {
            spans.push(self.span_of(&ways[way], before.map(|before| &ways[before])));
            before = Some(way);
        }
        let start = ways[split[0]].at;
        LostSplit {
            source: Range { start: spans[0].source.start, end: spans[spans.len() - 1].source.end },
            spans,
            score: own.score_from(start),
            won: won.score_from(start),
            step: own.decided_by(&won),
        }
    }

    fn add(&self, way: &Way, total: Total) -> Total {
        let wording = way.candidate.as_ref().map(|candidate| &candidate.wording);
        split::add(self.text, self.pieces, self.counts, way.at, way.next, wording, total)
    }

    fn span_of(&self, way: &Way<'a>, before: Option<&Way>) -> Span {
        match &way.candidate {
            Some(Candidate { kind, wording, next }) => self.span(way.at, *next, *kind, wording),
            None => {
                let before = before.and_then(|before| before.candidate.as_ref());
                let before = before.map(|candidate| &candidate.wording);
                let piece = &self.pieces[way.at];
                let alone = split::alone_after(before, self.text, piece, self.dictionaries);
                self.span(way.at, way.next, alone.kind, &alone.wording)
            }
        }
    }

    fn span(&self, at: usize, next: usize, kind: Kind, wording: &Wording) -> Span {
        let source = Range { start: self.places[at], end: self.places[next] };
        let mut span = unwritten(source, kind, wording);
        self.sent.restore(&mut span);
        span
    }
}
