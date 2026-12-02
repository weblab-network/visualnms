COMPOSE ?= $(shell if docker compose version >/dev/null 2>&1; then echo "docker compose"; else echo docker-compose; fi)

.PHONY: build up down
build:
	$(COMPOSE) -f compose.yaml build

up:
	$(COMPOSE) -f compose.yaml up -d --build

down:
	$(COMPOSE) -f compose.yaml down
