BLDDIR = build

# Necessary because zip copies leading directories if run from above targets
ABS_BLDDIR := $(abspath $(BLDDIR))

all: xpi

xpi:
	@mkdir -p "$(ABS_BLDDIR)"
	cd addon && zip -r - * -x \*.swp -x '#*#' -x \*~ > "$(ABS_BLDDIR)/lyz.xpi.tmp"
	mv "$(ABS_BLDDIR)/lyz.xpi.tmp" "$(ABS_BLDDIR)/lyz.xpi"

clean:
	rm -f "$(BLDDIR)/lyz.xpi" "$(BLDDIR)/lyz.xpi.tmp"

test:
	npm test
	npm run check

.PHONY: all clean test xpi
