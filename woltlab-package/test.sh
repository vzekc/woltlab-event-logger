#!/usr/bin/env bash
set -euo pipefail

PASS=0
FAIL=0
PACKAGE="de.classic-computing.eventlogger.tar"

pass() { PASS=$((PASS + 1)); echo "  PASS: $1"; }
fail() { FAIL=$((FAIL + 1)); echo "  FAIL: $1"; }

echo "=== PHP syntax ==="
err=$(find files -name '*.php' -exec php -l {} + 2>&1) && pass "php -l" || fail "php -l: $err"

echo "=== XML well-formedness ==="
for f in package.xml eventListener.xml; do
    if command -v xmllint >/dev/null 2>&1; then
        xmllint --noout "$f" 2>/dev/null && pass "$f" || fail "$f is not well-formed XML"
    elif command -v python3 >/dev/null 2>&1; then
        python3 -c "import xml.etree.ElementTree as ET; ET.parse('$f')" 2>/dev/null \
            && pass "$f" || fail "$f is not well-formed XML"
    else
        echo "  SKIP: $f (no xmllint or python3 found)"
    fi
done

echo "=== Package structure ==="
make -s build

# package.xml must be present at the archive root
tar tf "$PACKAGE" | grep -q '^package.xml$' \
    && pass "package.xml in archive root" \
    || fail "package.xml missing from archive root"

# eventListener.xml must be present
tar tf "$PACKAGE" | grep -q '^eventListener.xml$' \
    && pass "eventListener.xml in archive root" \
    || fail "eventListener.xml missing from archive root"

# files.tar must be present and must contain the listener class
tar tf "$PACKAGE" | grep -q '^files.tar$' \
    && pass "files.tar in archive" \
    || fail "files.tar missing from archive"

tar xf "$PACKAGE" files.tar -O | tar tf - | grep -q 'DebugEventLoggerListener.class.php$' \
    && pass "listener class inside files.tar" \
    || fail "listener class missing from files.tar"

echo "=== package.xml content ==="
# Required fields
for field in packagename version date requiredpackage; do
    grep -q "<$field" package.xml \
        && pass "<$field> present" \
        || fail "<$field> missing from package.xml"
done

# install instructions reference the right files
grep -q 'type="file"' package.xml \
    && pass "file instruction declared" \
    || fail "file instruction missing"
grep -q 'type="eventListener"' package.xml \
    && pass "eventListener instruction declared" \
    || fail "eventListener instruction missing"

echo "=== eventListener.xml content ==="
# Every listener must reference the class that actually ships
class="wcf\\\\system\\\\event\\\\listener\\\\DebugEventLoggerListener"
count=$(grep -c "<listenerclassname>" eventListener.xml)
matching=$(grep "<listenerclassname>" eventListener.xml | grep -c "DebugEventLoggerListener")
[ "$count" -eq "$matching" ] \
    && pass "all $count listeners point to shipped class" \
    || fail "$((count - matching))/$count listeners reference a class not in files.tar"

# inherit flag on the AbstractDatabaseObjectAction listener
grep -A5 'AbstractDatabaseObjectAction' eventListener.xml | grep -q '<inherit>1</inherit>' \
    && pass "inherit=1 on AbstractDatabaseObjectAction listener" \
    || fail "inherit flag missing — subclass events won't fire"

echo ""
echo "--- $PASS passed, $FAIL failed ---"
[ "$FAIL" -eq 0 ] || exit 1
