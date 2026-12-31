# src/components/rules — Gotchas

## Two UI Surfaces, One Set of Field Policies

`NewRuleModal` (create) and `RuleRow` (inline table edit) are two separate UI surfaces for
the same `TransformRule` fields. Any new field-level policy — validation, a derived
default, mode-aware rendering — must be wired into BOTH, not just one, or the two forms
silently diverge. Shared policy lives in `src/utils/dictionary/TransformRuleValidation.ts`
(raw field parse/reject: `parseValidatedNumber`, `parseValidatedKey`, `isValidMatchKind`,
`isValidSemanticType` — beside the load-time validator `validateTransformRule`, so both
enforce one key/number/enum contract) or `TransformRuleEngine.ts`
(derived-default/domain policy: `compareRulePrecedence`, `applyRule`,
`deriveCapitalizeExceptNForKeyEdit`) — never hand-roll the same check/derivation inline in
just one component. `extractHanChars` (the clipboard-prefill helper) lives there too, on the
same `HAN_CHAR` as `parseValidatedKey`.
`draftAsRule(draft)` is the one trimmed view of a new-rule draft, read by both the conflict
check (`RulesManager`) and the preview (`NewRuleModal`). A module owning the whole draft was
considered and skipped (ADR-056): `draft`/`setDraft` stay the modal's interface.

**What an edited value means is one function, not two components**:
`commitRuleField(rule, field, raw)` for `RuleRow`'s text cells and
`commitRuleDraft(draft)` for the modal's Save (via `RulesManager.save`), with the modal's gate
and message from `ruleDraftProblem`. Empty `charCount`/`label`/`moveReplacement` is absent;
empty `capitalizeExceptN` is invalid; the key and optional text are trimmed. RuleRow's
optional cells pass `allowEmpty` to `EditableCell` (`src/components/EditableCell.tsx`) — without it `useInlineFieldEdit` never
commits an emptied cell, so "—"/any cannot be set inline.
`RuleFieldParity.test.tsx`'s second describe pins the empty meaning on both surfaces.

**The derivation-skipped-on-one-path bug class is guarded by the shared functions above**
(confirmed once: `key`'s `capitalizeExceptN` derivation was missing from one of the 3 call
sites). All 3 call sites (`RuleRow.tsx` through `commitRuleField`, `RulesManager.tsx`, and
`NewRuleModal.tsx`'s `handleKeyChange`) have behavioral tests. What's NOT guarded is a brand-new field's JSX simply never being
added to one of the two files — a presence gap, not a policy gap. `__tests__/
RuleFieldParity.test.tsx` catches that: it asserts every `TransformRule` field renders
some queryable control in both `NewRuleModal` and `RuleRow`, and its own second test
(`every TransformRule field has a parity entry above`) fails loudly if a new field is
added to the type but never added to the test's own field list. Add a new field's locator
pair there when you add the field to the two components — a full schema-driven
dual-renderer was considered and rejected: the two surfaces'
widgets are legitimately different per field (a form checkbox vs. a compact table-cell
toggle chip, see below) and unifying rendering would trade locality for no real leverage
gain at this fixed 2-surface, 9-field scope.

**`NewRuleModal`'s visible text and its accessible names deliberately differ.** It shows
plain wording — "Move to front", "Lowercase last N", "Only at N
characters", "Ends with / Starts with" — but each control keeps the old field-label name
("Relocate to opposite end", "Capitalize except N", "Total-length limit (optional)", "Match"),
because `RuleFieldParity.test.tsx` and `RulesManager.test.tsx` find each field by that name in
both surfaces. Rename a control's `aria-label` only together with those locators. Its preview
(`previewRuleGuess` in `TransformRuleEngine.ts`, given every saved rule so precedence applies)
shows the Add form's _guess_ for each matching source, not a rewrite of
the saved entry — rules never touch saved entries.

## `TransformRule.relocate` is a boolean

`relocate: boolean` is the field's name and type everywhere in memory, so the type enforces
the domain (GLOSSARY.md "Transform Rule"). `TransformRuleBackend.loadTransformRules` still
migrates a persisted `moveWords` key (`0`/`1`) to `relocate` on load, for hand-edited or
exported files; never use `moveWords` at a new call site. `transform-rules.json`'s Rust side
is a bare `serde_json::Value` pass-through with no typed `TransformRule` struct, so any field
change (add/rename/retype) is TS-only.

## Compact Toggle-in-a-Table-Cell Pattern

A `<select>` crops in a narrow table cell, so a 2-state field renders as a pair of small
chip buttons instead. The shape is `BinaryToggleChips<T>` (`src/components/dictionary/
TableBuildingBlocks.tsx`), built on the same `BadgeChip` primitive `SemanticTypeToggleCell`/
`TypeToggleCell` use. A third narrow-cell 2-state field should call `BinaryToggleChips` with
its own `options` array — do NOT create a new `XyzToggle.tsx` file that re-derives the chip
styling; that's the exact duplication this unification closed. `RuleRow.tsx`'s `matchKind`/
`relocate` cells are the reference call sites.

## Saving: one writer, one queue

`useTransformRuleEditor()` (`src/hooks/useTransformRules.ts`) is the only writer, and only `RulesManager` calls it. Anything else that needs the rules — the Add form's seed and preview — calls the read-only `useTransformRules()`, which has no operations to call. Every change is a function of the rule list committed through `TransformRuleBackend.commitRuleChange`, which queues it on the rules App File (GLOSSARY.md "Transform Rule", "App file"). Do not add a queue, a ref copy of the saved rules, or a whole-list save to a hook: the backend's cache is the one copy. An edit sends the rule's id and a function that sets its own field to the value chosen (`updateRule(id, edit)`), never the rule as shown and never a flip: behind a save that fails, the first saves the failed change too, the second the opposite of the click. The pending overlay (`withPending`, `pendingRef`) stays in the editor, not the backend: the Add form must not see unsaved rules (ADR-107). So the editor's `rules` already hold a rule whose save is still running: anything that checks that rule against them must leave out its own copy (the new-rule form once reported a conflict with itself).
