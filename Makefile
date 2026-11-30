DEMO ?= 0
DEMO_PORT ?= 18769
DEMO_ACCESS ?= read-only
DEMO_PYTHON ?= /usr/bin/python3
export DEMO_PORT DEMO_ACCESS MODE ROLE
COMPOSE ?= $(shell if docker compose version >/dev/null 2>&1; then echo "docker compose"; else echo docker-compose; fi)

ifneq ($(DEMO),0)
ifneq ($(DEMO),1)
$(error DEMO must be 0 or 1)
endif
endif

ifeq ($(DEMO),1)
ifneq ($(DEMO_ACCESS),read-only)
ifneq ($(DEMO_ACCESS),full)
$(error DEMO_ACCESS must be read-only or full)
endif
endif
endif

.PHONY: build up down demo demo-images demo-login demo-access
build:
	$(COMPOSE) -f compose.yaml build
ifeq ($(DEMO),1)
	$(DEMO_PYTHON) lab/frame_relay/demo.py --images-only
endif

ifeq ($(DEMO),1)
up: demo
down:
	@echo 'Stop the foreground demo with Ctrl+C in its launcher terminal.' >&2
else
up:
	$(COMPOSE) -f compose.yaml up -d --build

down:
	$(COMPOSE) -f compose.yaml down
endif

demo:
	$(DEMO_PYTHON) lab/frame_relay/demo.py --access "$$DEMO_ACCESS"

demo-images:
	$(DEMO_PYTHON) lab/frame_relay/demo.py --images-only --access "$$DEMO_ACCESS"

demo-login:
	$(DEMO_PYTHON) lab/frame_relay/demo.py --show-login $(if $(ROLE),--login-role "$$ROLE")

demo-access:
	$(DEMO_PYTHON) lab/frame_relay/demo.py --set-access "$$MODE"
