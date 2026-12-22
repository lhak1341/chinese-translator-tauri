# Issue tracker

This repo uses **GitHub Issues** as its tracker (`gh` CLI, repo `lhak1341/chinese-translator-tauri`).

**The repo is public, so every issue and comment is too.** Post totals and short matched spans; keep book passages, book titles and judging sheets in the gitignored `temp/`.

## Wayfinding operations (wayfinder / to-tickets / to-spec)

- **Sub-issues**: native GitHub sub-issues via the `addSubIssue` GraphQL mutation (`issueId` = parent, `subIssueId` = child).
- **Blocking**: native GitHub issue dependencies via the `addBlockedBy` GraphQL mutation. The field is `blockingIssueId`, **not** `blockedByIssueId` — easy to get backwards, the API rejects the wrong name with a clear error.
- **Reading the map**: `gh api repos/lhak1341/chinese-translator-tauri/issues/<map>/sub_issues --paginate` lists the children with state and assignees; GraphQL `issue(number:N){blockedBy(first:10){nodes{number state}}}` reads a ticket's blockers, so the frontier is open, unassigned children whose blockers are all closed.
- **Recording a result on the map**: a map keeps no comments; each result is a newest-first bullet in its body's "Decisions so far" (`gh issue edit <map> --body-file`, editing only that list). Link every ticket a decision spawns as a sub-issue too: #103 and #116–#118 were named in the body but left off #73's child list until 2026-12-09.
- **Existing labels**: `wayfinder:map`, `wayfinder:research`, `wayfinder:prototype`, `wayfinder:grilling`, `wayfinder:task`, `ready-for-agent`. Create any that are missing with `gh label create` before use — don't assume they exist.
