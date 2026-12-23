# src/utils/highlighting — Semantic arrays and segments

Which path uses which builder: [`docs/guides/architecture.md`](../../../docs/guides/architecture.md), "Semantic Arrays".

- **Order by text position only through `compareByTokenIndex`/`resolveTokenIndex`** (`TextPositionMapper.ts`). Chunks finish out of order, so a semantic array's index is completion order, not text order. Hand-written comparators once disagreed on a missing `tokenIndex`, which sorts last. `occurrenceInSource` in `CharacterOnlyBridge.ts` is a count with its own fallback, not a sort: leave it alone.
- **`SemanticArrayBuilder.ts` builds and `SemanticArrayValidator.ts` validates**; do not repeat the capacity and sync check on the builder. A new field goes in `SemanticArrayMetadata` (`src/types/SemanticTypes.d.ts`, which says who reads each), is set in `addUnit()` and handled in `setPositionByMatch()`.
- **Test short and long texts separately.** `precomputeOriginalSegments` uses `buildSegmentsFromPositions` only when every unit has an `originalStart`, which in practice means a text of one chunk, with no punctuation inside. In a later chunk `postProcess` passes a chunk-local `tokenIndex` while `addUnit` stored the global one, so no unit matches and it stays `-1` (ADR-036 addendum).
