import type { ChapterPatternCandidate, ChapterPatternId } from '../../types/ReaderTypes';

export const CHAPTER_PATTERN_LABELS: Record<ChapterPatternId, string> = {
  chapter: 'Chapter (第...章)',
  section: 'Section (第...节)',
  volume: 'Volume (第...卷)',
  hui: 'Hui (第...回)',
  bareNumber: 'Numbered lines',
};

/** `null` means too few hits for the number to mean anything. */
export function formatMedianGap(candidate: ChapterPatternCandidate): string {
  return candidate.medianGap == null ? '—' : String(Math.round(candidate.medianGap));
}

export function formatRegularity(candidate: ChapterPatternCandidate): string {
  return candidate.regularity == null ? '—' : `${Math.round(candidate.regularity * 100)}%`;
}

export function candidateSummary(candidate: ChapterPatternCandidate): string {
  const parts = [`${candidate.hitCount} hit${candidate.hitCount === 1 ? '' : 's'}`];
  if (candidate.medianGap != null) parts.push(`median gap ${formatMedianGap(candidate)}`);
  if (candidate.regularity != null) parts.push(`${formatRegularity(candidate)} regular`);
  return parts.join(', ');
}
