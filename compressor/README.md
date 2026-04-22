# WoltLab Event Log Compressor

Tails the JSON-line event log produced by the `woltlab-package` WCF
plugin, correlates related raw events, and emits a smaller stream of
high-level JSON events to stdout or NATS.

## Build

    npm install
    npm run build

## Run

    node dist/index.js <log-file> [options]

    --output stdout               write JSON lines to stdout (default)
    --output nats://host[:port]   publish each event on its `type` subject
    --subject-prefix woltlab      prepend `woltlab.` to every subject
    --inactivity-seconds 60       user.inactive threshold (default 60s)
    --from-start                  read from the beginning of the file
                                  (replay mode; inactivity uses log time,
                                   not wall clock)

Example:

    node dist/index.js /var/www/forum/html/log/events.log \
        --output nats://nats.internal:4222 \
        --subject-prefix woltlab

## Running under systemd

A unit file, an example config, and an idempotent installer live under
`systemd/` and `install.sh`. The unit reads all runtime configuration
from an `EnvironmentFile`, so you can change the NATS URL without
touching the unit.

Install or upgrade:

    npm install
    npm run build
    sudo ./install.sh

The script is safe to re-run:

- Code under `/opt/woltlab-compressor` is refreshed from `dist/` and
  `node_modules/`, with stale files removed.
- The systemd unit at `/etc/systemd/system/woltlab-compressor.service`
  is replaced.
- `/etc/woltlab-compressor.conf` is **only** written on the first run
  (copied from the example); on subsequent runs your edits are kept.
- On a fresh install the service is enabled but left stopped with a
  note to edit the config. On an upgrade the service is restarted.

Override paths via env vars if you need to:

    sudo INSTALL_DIR=/srv/compressor \
         CONFIG_FILE=/etc/compressor.conf \
         ./install.sh

Check it:

    systemctl status woltlab-compressor.service
    journalctl -u woltlab-compressor.service -f

### NATS authentication

Embed user/password in the NATS URL:

    NATS_URL=tls://forum:hunter2@nats.example.internal:4222

Characters that are reserved in URLs (`@`, `:`, `/`, `#`, `?`) must be
percent-encoded in the password (e.g. `@` → `%40`). The compressor
strips the userinfo from the URL before handing it to the nats client
so the password isn't re-serialized into error messages.

If the URL contains a password, tighten permissions on the config so
only root and the service user can read it:

    sudo chmod 0640 /etc/woltlab-compressor.conf
    sudo chgrp www-data /etc/woltlab-compressor.conf

The shipped unit runs as `www-data` (same user as the web server, so it
can read `events.log`) with conservative hardening
(`ProtectSystem=strict`, `NoNewPrivileges`, private `/tmp`, …). Adjust
`User=` / `Group=` in the unit if your forum runs under a different
account.

## Output events

Each output line is a JSON object with a `type` field suitable as a NATS
subject. Current types:

| type                   | when                                                     |
|------------------------|----------------------------------------------------------|
| `user.active`          | first action from a user after ≥ inactivity-seconds idle |
| `user.inactive`        | no action from a user for inactivity-seconds             |
| `forum.post.created`   | new thread published (first post of a new thread)        |
| `forum.reply.created`  | reply published to an existing thread                    |
| `forum.post.liked`     | reaction on a post                                       |
| `user.registered`      | new user account created                                 |

Posts and replies include resolved `thread` context and a `board` array
listing the full board path from root to leaf, e.g.
`[{id: 10, title: "Hardware"}, {id: 30, title: "Vintage"},
{id: 66, title: "Sonstige"}]`. Likes include the target post's context
if the compressor has observed the post's creation (from a short LRU
cache); otherwise only the post id is present.

## Log rotation

The tailer polls the file and detects rotation two ways:

- **`create`-style rotation** (logrotate renames the old file and creates
  a new one): the inode changes, so the tailer reopens the new file.
- **`copytruncate`-style rotation**: the inode is unchanged but the file
  shrinks, so the tailer resets its read position to 0.

Missing files are tolerated — the tailer waits for the path to reappear.

## Internal state and bounded memory

The compressor keeps only a small amount of correlation state, all of
which is periodically swept:

- **`lastSeen`** — one entry per user seen recently. Used to detect
  `user.active` / `user.inactive`. Entries older than an hour are
  dropped.
- **`pendingPosts`** — a `PostAction.triggerPublication` is buffered for
  a few seconds to see whether a matching `ThreadAction.create` follows.
  If it does, the post is emitted as `forum.post.created`; otherwise as
  `forum.reply.created`.
- **`recentThreadCreates`** — handles the opposite ordering; entries
  expire after the same short window.
- **`postContext`** — LRU cache mapping post id to the thread/board/author
  context, used to enrich `forum.post.liked` events. Bounded to
  10 000 entries.

The internal clock is driven by the `time` field of each log entry; in
live mode it also advances with wall clock so `user.inactive` still
fires during quiet periods. With `--from-start` the wall-clock advance
is disabled, so replays of historical logs produce the right inactivity
timing instead of marking every user inactive at startup.
