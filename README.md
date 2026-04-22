# WoltLab Event Logger

Observability pipeline for a WoltLab WCF / WBB forum. It turns internal
forum activity into a stream of high-level JSON events that downstream
consumers (NATS subscribers, log collectors, chat bots, dashboards, …)
can react to without knowing anything about WoltLab's internals.

The system has two parts, each in its own subdirectory:

## `woltlab-package/` — the WCF plugin

A minimal WoltLab package that hooks into `AbstractDatabaseObjectAction`
(and a few specific forms) and appends every event as a JSON line to
`<WCF_DIR>/log/events.log`. Events carry the acting user, the action
name, object IDs, and — for post actions — the resolved thread and
board titles.

Build, test, install instructions and the shipped logrotate config live
in [`woltlab-package/README.md`](woltlab-package/README.md).

## `compressor/` — the log compressor

A TypeScript service that tails `events.log` (handling both
rename-and-create and copy-truncate log rotation), correlates related
raw events, and emits a smaller stream of high-level events to either
stdout (JSON lines) or a NATS subject. Event types are suitable as NATS
subjects, e.g. `user.active`, `user.inactive`, `forum.post.created`,
`forum.reply.created`, `forum.post.liked`, `user.registered`.

Usage, event schema, and CLI flags are documented in
[`compressor/README.md`](compressor/README.md).

## Data flow

    forum activity
          │
          ▼
    WCF event system
          │  (woltlab-package hooks finalizeAction, saved, …)
          ▼
    events.log  (JSON lines, rotated daily)
          │
          ▼
    compressor  (tail + correlate + bounded state)
          │
          ▼
    stdout  or  nats://…
