# Features and specs

Design documents live here, one per feature. A feature document records **what
we want and what was decided** — including the decisions we took _against_
something — so that a later change can tell "this was never considered" from
"this was considered and rejected".

| feature                                                                           | status                                       | document                                   |
| --------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------ |
| **Endpoint map** — a `secret`/`connection` policy target that names one operation | implemented, open for review (PR #1)         | [`endpoint-map.md`](./endpoint-map.md)     |
| **Per-item endpoint permissions** — the map compiled from an item's own API       | proposed; substrate done, compiler not built | [`permission-map.md`](./permission-map.md) |

Conventions used by these documents:

- **Decision log** (`D1`, `D2`, …) — one row per ruling, with status
  (`implemented`, `accepted`, `deferred`, `cut`) and the reason. IDs are stable;
  supersede a row rather than renumbering, and say what superseded it.
- **Findings** (`B*`, `M*`) — review results, only ever referenced from a
  decision entry, never silently dropped.
- **Slices** — the order work happens in, with the dependency that makes the
  order non-negotiable. A slice that ships must be reflected here.

The substrate documents stay short: a feature doc names the laws the code must
keep, and the code names the doc. Local deployment of a branch (a sandbox
stack on another port range, workarounds for a host without `libssl-dev`, …) is
never stored here — that belongs in the operator's own notes, so the repo only
carries what is true of the product.
