PACKAGE_NAME = de.classic-computing.eventlogger
PACKAGE_FILE = $(PACKAGE_NAME).tar

.PHONY: build clean lint test

build: $(PACKAGE_FILE)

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
