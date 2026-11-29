# Prototypes

Throwaway references from wayfinder tickets. Fake data, no tests, not production code. Open the HTML file in a browser.

| File                                                         | Settles                                                                        |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| [candidate-finder-panel.html](./candidate-finder-panel.html) | Candidate finder panel in the Reader: look and behaviour (map #35, ticket #39) |

A prototype of a change inside an existing tab lives on a `prototype/<name>` branch instead: mounted behind a dev-build-only button in that tab, read-only over the real stores, variants switched by an on-screen bar (the WebView has no URL bar for `?variant=`). Run `bun run tauri:dev` on the branch. Example: the prototype/cross-dictionary-workspace branch (map #54, ticket #56).
