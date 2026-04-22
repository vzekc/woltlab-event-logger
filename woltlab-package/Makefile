PACKAGE_NAME = de.classic-computing.eventlogger
PACKAGE_FILE = $(PACKAGE_NAME).tar

.PHONY: build clean lint test bump-version

build: $(PACKAGE_FILE)

# Usage: make bump-version VERSION=1.6.0
# Rewrites <version> and <date> in package.xml.
bump-version:
	@test -n "$(VERSION)" || { echo "usage: make bump-version VERSION=x.y.z"; exit 2; }
	@sed -i -E 's|<version>[^<]*</version>|<version>$(VERSION)</version>|' package.xml
	@sed -i -E "s|<date>[^<]*</date>|<date>$$(date +%Y-%m-%d)</date>|" package.xml
	@echo "Bumped to $(VERSION) on $$(date +%Y-%m-%d)"

files.tar: $(shell find files -type f)
	tar cf $@ -C files lib/

$(PACKAGE_FILE): package.xml eventListener.xml files.tar
	tar cf $@ package.xml eventListener.xml files.tar

clean:
	rm -f files.tar $(PACKAGE_FILE)

lint:
	@echo "--- Checking PHP syntax ---"
	find files -name '*.php' -exec php -l {} +
	@echo "--- Validating XML ---"
	xmllint --noout package.xml eventListener.xml

test: build
	./test.sh
