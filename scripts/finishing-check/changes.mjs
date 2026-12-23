/**
 * Says which change of spec #153, section 4, makes a difference between today's finished text and the
 * native engine's, for `bun run finishing-check`. A difference no change makes is a bug, in the
 * finishing walk or in this list. Pure.
 *
 * The rules here read the SOURCE around a difference, not the walk's code, so a wrong rule in the
 * walk is not repeated here.
 *
 * @import { Difference, Span } from './compare.mjs'
 */

/** @type {Record<string, string>} */
export const CHANGES = {
  1: 'no stray space before a mark, one after an ellipsis',
  2: 'an indent is dropped, every line break stays',
  3: 'a capital after an ellipsis, but none after a pause or in a stammer',
  4: 'speech after a comma starts with a capital',
  5: 'a translation is written as the dictionary has it',
  6: 'Latin text, digits and their marks stay as the book has them',
  7: 'straight quotes pair on their line',
  one: "one set of rules, where today's readings differ or one is not consistent",
};

const LETTER = /[\p{L}\p{N}]/u;
/** Latin text or digits, with the marks inside a run of them. */
const LATIN = String.raw`(?:(?!\p{Script=Han})[\p{L}\p{N}])`;
const LATIN_MARKS = String.raw`[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e’ ]*`;
const ENDS_IN_LATIN = new RegExp(LATIN + LATIN_MARKS + '$', 'u');
const STARTS_WITH_LATIN = new RegExp('^' + LATIN_MARKS + LATIN, 'u');
const ELLIPSIS = /…|\.\.|。。/;
const STARTS_SENTENCE = /[。．！？：!?:]|(?<!\.)\.(?!\.)/;
const QUOTES = { '“': '”', '‘': '’', '「': '」', '『': '』', '﹁': '﹂', '"': '"' };

const OPENS = /[([{<«“‘（［｛【〔〖《〈「『﹁]/;

/** Marks that end what is before them: nothing goes between the two. */
const ENDS = /^[,.!?:;，。．！？：；、…”’」』﹂»>)\]}）］｝】〕〗》〉]/;
/** Latin text or a number with a sign on it (#1, $5): the sign is part of the word. */
const SIGNED = /^[#$&@*+\-]+[a-z\d]/i;
/** An ellipsis, and what closes after it. */
const ENDS_IN_ELLIPSIS = /(?:…|\.\.|。。)[”’"」』﹂»>)\]}）］｝】〕〗》〉\s]*$/;

/** Whether the native engine spaces a straight quote as a pair on its line should be: outside only. */
function isPaired(line, after, native) {
  const quotes = line.split('"').length - 1;
  // Right after a quote, or right before one.
  if (/"\s*$/.test(line)) {
    if (quotes % 2 === 1) return native === '';
    if (LETTER.test(after[0]) || OPENS.test(after[0]) || SIGNED.test(after)) return native === ' ';
    return !ENDS.test(after) || native === '';
  }
  if (!after.startsWith('"')) return false;
  const isOutside = quotes % 2 === 0 && !OPENS.test(line.trimEnd().at(-1) ?? '');
  return native === (isOutside ? ' ' : '');
}

/** Whether the quote that `rest` is the inside of ends as speech does, on its own line. */
function isSpeech(open, rest) {
  const close = QUOTES[open];
  let depth = 0;
  for (let i = 0; i < rest.length && rest[i] !== '\n'; i++) {
    if (rest[i] === close && depth-- === 0) {
      return /[。．！？….!?][”’」』﹂"\s]*$/.test(rest.slice(0, i));
    }
    if (rest[i] === open) depth++;
  }
  return false;
}

/** Whether an ellipsis is between a word and the one before it on the line, and nothing stronger. */
const isAfterEllipsis = (line, marks) =>
  line !== marks && ELLIPSIS.test(marks) && !STARTS_SENTENCE.test(marks);

/**
 * Whether the sentence goes on after the ellipsis: a pause follows it, or the entries before it are
 * said again right after it, spaces aside.
 */
function goesOn({ start, line, marks, after }, spans) {
  if (/[，、；,;](?!.*(?:…|\.\.))/s.test(marks)) return true;
  if (/[^….\s]/.test(marks)) return false;
  const bare = (text) => text.replace(/\s/g, '');
  const next = bare(/^(?:[\p{L}\p{N}]|[^\S\n])*/u.exec(after)[0]);
  const words = line.slice(0, line.length - marks.length);
  const run = /(?:[\p{L}\p{N}]|\s)*$/u.exec(words).index;
  const from = start - line.length;
  return spans.some(({ source }) => {
    const at = source.start - from;
    return at >= run && at < words.length && next.startsWith(bare(words.slice(at)));
  });
}

/** Whether a word is the first of speech after a comma. A second straight quote opens none. */
function isInSpeech(line, after) {
  const quote = /[，,]\s*([“‘「『﹁"])\s*$/.exec(line)?.[1];
  const isClosing = quote === '"' && line.split('"').length % 2 === 1;
  return quote !== undefined && !isClosing && isSpeech(quote, after);
}

/**
 * Where a difference is in the source: its line up to there, the text after it, and the range of the
 * book's spaces between the two.
 *
 * @param {string} source
 * @param {Span[]} spans
 * @param {Difference} difference
 */
function placeIn(source, spans, { before, after }) {
  const isInside = before === after;
  const start = isInside ? spans[before].source.start : (spans[before]?.source.end ?? 0);
  const end = isInside ? start : (spans[after]?.source.start ?? source.length);
  const line = source.slice(source.lastIndexOf('\n', start - 1) + 1, start);
  // The marks and spaces between the word before and this place.
  const marks = /[^\p{L}\p{N}]*$/u.exec(line)[0];
  return { isInside, start, end, line, marks, after: source.slice(end) };
}

/**
 * The change that makes a difference; null when none does.
 *
 * @param {string} source
 * @param {{ text: string, spans: Span[] }} native
 * @param {Difference & { at: number }} difference
 * @param {'full' | 'characterOnly'} reading
 */
export function changeOf(source, native, difference, reading) {
  const { type, native: ours } = difference;
  const place = placeIn(source, native.spans, difference);
  const { line, marks } = place;
  const span = native.spans[difference.after];
  const isFirstLetter =
    span?.output && !LETTER.test(native.text.slice(span.output.start, difference.at));

  if (type === 'space') {
    // At either end of a line: only the line breaks of the book are left there.
    const spaces = /\s*$/.exec(source.slice(0, place.end))[0];
    const isLineEnd = !line.trim() || !place.after.trim();
    if (!place.isInside && isLineEnd && ours === spaces.replace(/[^\n]/g, '')) return '2';
  }
  if (place.isInside && (!isFirstLetter || type !== 'case') && span.translation !== null)
    return '5';
  const isLower = ours === ours.toLowerCase();
  const isAfterDigit = /[０-９]\s*$/.test(line);
  if (type === 'case' && isFirstLetter) {
    // Latin text has the book's own letter.
    if (span.kind === 'plain') return ours === LETTER.exec(place.after)?.[0] ? '6' : null;
    // No rule takes away a capital the dictionary has.
    if (isLower && LETTER.exec(span.translation ?? '')?.[0] !== ours) return null;
    if (isAfterEllipsis(line, marks) && isLower === goesOn(place, native.spans)) return '3';
    if (!isLower && isInSpeech(line, place.after)) return '4';
    // Full-width digits are digits, so the word after one starts no sentence. Today they are marks.
    if (isLower && isAfterDigit) return '6';
  }
  if (type !== 'space') {
    const isRaw = !place.isInside && place.after.startsWith(ours);
    return isRaw && ENDS_IN_LATIN.test(line) && STARTS_WITH_LATIN.test(place.after) ? '6' : null;
  }
  if (ENDS_IN_LATIN.test(line) && STARTS_WITH_LATIN.test(place.after)) {
    // An entry that starts with a digit is a word; today it is spaced as the digit is.
    if (ours === ' ' && span.kind !== 'punctuation' && span.translation !== null) return 'one';
    return ours === (place.end > place.start ? ' ' : '') ? '6' : null;
  }
  if (ours === ' ' && (isAfterDigit || /^[０-９]/.test(place.after))) return '6';
  // A sign stays on its number or Latin text.
  if (ours === '' && place.start === place.end && /[#$&@*+-]$/.test(line)) {
    if (/^[a-z\d]/i.test(place.after)) return '6';
  }
  if (isPaired(line, place.after, ours)) return '7';
  if (ours === '' && ENDS.test(place.after) && reading === 'characterOnly') return '1';
  const isBeforeWord = LETTER.test(place.after[0]) || SIGNED.test(place.after);
  if (ours === ' ' && ENDS_IN_ELLIPSIS.test(marks) && isBeforeWord) return '1';
  // Today's full translation spaces a word from the marks before it, except from marks in a quote
  // after a colon and from brackets that hold only marks.
  const isLeftOut = /[：:][“‘"][^\p{L}\p{N}\s]+$|\([^\p{L}\p{N}\s]+\)$/u.test(line);
  if (ours === ' ' && isLeftOut && LETTER.test(place.after[0])) return 'one';
  return null;
}

/**
 * Where to look for a difference in today's other reading; null where that one decides nothing. It
 * decides no lost space between a mark and a word: full translation has the rule there, and
 * character-only's lack of it must not explain a walk that lost it.
 */
export function otherPlace(source, spans, difference, reading) {
  const { isInside, start, after } = placeIn(source, spans, difference);
  const isLost = difference.type === 'space' && difference.native === '';
  if (isInside || (reading === 'full' && isLost && LETTER.test(after[0]))) return null;
  return { type: difference.type, start };
}

/**
 * The places where a change should show in the native engine's text and does not: there the walk does
 * as today's engine does, so comparing the two finds nothing. Changes 3, 4 and 7; both readings would
 * have to lose the others at once, and today's two differ there.
 *
 * @param {string} source
 * @param {{ text: string, spans: Span[] }} native
 */
export function missedChanges(source, native) {
  const missed = [];
  let before = -1;
  native.spans.forEach((span, after) => {
    const { output, translation } = span;
    // A space of the book is between the two places, not one of them.
    const own = source.slice(span.source.start, span.source.end);
    if (!output || /^[^\S\n]+$/.test(own)) return;
    const place = placeIn(source, native.spans, { before, after });
    const { line, marks } = place;
    const end = native.spans[before]?.output.end ?? 0;
    const miss = (change) =>
      missed.push({
        type: 'missed',
        missed: change,
        at: output.start,
        before,
        after,
        today: '',
        native: '',
      });

    const letter = LETTER.exec(native.text.slice(output.start, output.end))?.[0];
    if (letter && translation !== null && span.kind !== 'punctuation') {
      const written = LETTER.exec(translation.normalize('NFC'))?.[0];
      const isSpeechStart = isInSpeech(line, place.after);
      // A pattern's own first letter is a variable's: what fills it may be a name.
      const isRaised =
        letter !== written && letter !== letter.toLowerCase() && span.kind !== 'pattern';
      const isSmall = letter !== letter.toUpperCase();
      if (!isSpeechStart && isAfterEllipsis(line, marks)) {
        if (goesOn(place, native.spans) ? isRaised : isSmall) miss('3');
      }
      if (isSmall && isSpeechStart) miss('4');
    }
    const isLatin = ENDS_IN_LATIN.test(line) && STARTS_WITH_LATIN.test(place.after);
    const isByQuote = /"\s*$/.test(line) || (line.trim() !== '' && place.after.startsWith('"'));
    const gap = native.text.slice(end, output.start);
    if (isByQuote && !isLatin && !isPaired(line, place.after, gap)) miss('7');
    before = after;
  });
  return missed;
}
