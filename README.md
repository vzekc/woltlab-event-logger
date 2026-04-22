# WoltLab Debug Event Logger

A minimal WoltLab WCF 3 package that logs events to a file for debugging.
It hooks into `AbstractDatabaseObjectAction.finalizeAction` (with inheritance,
so all subclasses like PostAction, LikeAction, ThreadAction are covered),
`LoginForm.saved`, and `RegisterForm.saved`.

Events are written as JSON lines to `<WCF_DIR>/log/events.log`.

## Prerequisites

- `php` (for syntax checking)
- `xmllint` (for XML validation, usually in `libxml2-utils`)

## Building

    make build

This produces `de.classic-computing.eventlogger.tar`.

## Testing

    make test

This runs `test.sh`, which checks:

- PHP syntax (`php -l` on all `.php` files)
- XML well-formedness of `package.xml` and `eventListener.xml`
- The built `.tar` contains the expected files at the right paths
- `package.xml` declares required fields and install instructions
- `eventListener.xml` listeners all reference the shipped class
- The `inherit` flag is set on the `AbstractDatabaseObjectAction` listener

## Installing

1. Open the WoltLab ACP (Administration Control Panel).
2. Go to **Packages > Install Package**.
3. Upload `de.classic-computing.eventlogger.tar` and follow the wizard.

## Watching events

    tail -f /path/to/wcf/log/events.log

Example output:

    {"time":"2026-04-22T14:30:01+00:00","class":"wcf\\form\\LoginForm","event":"saved"}
    {"time":"2026-04-22T14:30:15+00:00","class":"wbb\\data\\post\\PostAction","event":"finalizeAction","action":"create","objectIDs":[]}
    {"time":"2026-04-22T14:30:22+00:00","class":"wcf\\data\\like\\LikeAction","event":"finalizeAction","action":"like","objectIDs":[42]}

## Log rotation

The shipped `woltlab-events.logrotate` config rotates `events.log` daily
into files named `events-YYYY-MM-DD.log` and keeps the last 5 days.

Install it:

    sudo cp woltlab-events.logrotate /etc/logrotate.d/woltlab-events

Verify and force a test run:

    sudo logrotate -d /etc/logrotate.d/woltlab-events    # dry run
    sudo logrotate -f /etc/logrotate.d/woltlab-events    # force once to test

The `create 0644 www-data www-data` line assumes the web server runs as
`www-data`. If your setup differs, edit the config to match. Check with:

    ps aux | grep -E 'apache|nginx|php-fpm'

Note: logrotate is driven by `/etc/cron.daily`, typically around 06:00. The
rotation date in the filename is the time of rotation, not the time of the
content. For midnight-aligned rotation, add an explicit cron entry:

    0 0 * * *  root  /usr/sbin/logrotate /etc/logrotate.d/woltlab-events

## Uninstalling

ACP > Packages > find "Debug Event Logger" > Uninstall.
WoltLab removes the event listener registrations automatically.
