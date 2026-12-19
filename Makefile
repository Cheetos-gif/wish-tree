# Offline development commands. Each target runs one Docker Compose command (or one pnpm
# command for gen and smoke), so GNU Make behaves the same on Linux, macOS and Windows.
# Docker is the only requirement for the running stack. See README.md, "Local development".

.DEFAULT_GOAL := help

PROJECT := wish-tree-local
COMPOSE := docker compose --project-name $(PROJECT)
SERVICES := web api

# Published ports on 127.0.0.1. Override per command, for example: make up LOCAL_WEB_PORT=5174
LOCAL_WEB_PORT ?= 5173
LOCAL_API_PORT ?= 8080
LOCAL_S3_PORT ?= 8333
LOCAL_MAIL_PORT ?= 8025
export LOCAL_WEB_PORT LOCAL_API_PORT LOCAL_S3_PORT LOCAL_MAIL_PORT

# Docker Compose 2.24.0 or newer (read only by `make doctor`).
COMPOSE_VERSION = $(patsubst v%,%,$(strip $(shell docker compose version --short)))
COMPOSE_MAJOR = $(word 1,$(subst ., ,$(COMPOSE_VERSION)))
COMPOSE_MINOR = $(word 2,$(subst ., ,$(COMPOSE_VERSION)))
OLD_MINORS := 0 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23
COMPOSE_OK = $(if $(filter 0 1,$(COMPOSE_MAJOR)),,$(if $(filter 2,$(COMPOSE_MAJOR)),$(if $(filter $(OLD_MINORS),$(COMPOSE_MINOR)),,ok),$(if $(COMPOSE_MAJOR),ok)))

.PHONY: help setup dev up down logs status doctor seed check gen smoke reset

help:
	$(info Wish Tree offline stack. No AWS account or credentials are used.)
	$(info )
	$(info make setup    build the web, api and init images)
	$(info make dev      run the stack in the foreground (Ctrl+C stops it))
	$(info make up       start the stack in the background and wait until it is healthy)
	$(info make down     stop the stack; local data is kept)
	$(info make logs     follow the web and api logs)
	$(info make status   list the stack's containers)
	$(info make doctor   check Docker, Docker Compose 2.24.0+ and compose.yaml)
	$(info make seed     insert missing sample data again; existing data is never overwritten)
	$(info make check    run every repository check in a container)
	$(info make gen      regenerate API types and Go code (needs Node, pnpm and Go))
	$(info make smoke    run the isolated end-to-end test (needs Node, pnpm, Playwright Chromium))
	$(info make reset CONFIRM=$(PROJECT)   delete all local data and start again)
	$(info )
	$(info Web http://localhost:$(LOCAL_WEB_PORT)   API http://localhost:$(LOCAL_API_PORT)   Mail http://localhost:$(LOCAL_MAIL_PORT))

setup:
	$(COMPOSE) build $(SERVICES) init

dev:
	$(COMPOSE) up --build $(SERVICES)

up:
	$(COMPOSE) up --build --detach --wait $(SERVICES)

down:
	$(COMPOSE) down

logs:
	$(COMPOSE) logs --follow $(SERVICES)

status:
	$(COMPOSE) ps

doctor:
	docker version --format "Docker Engine {{.Server.Version}}"
	$(if $(COMPOSE_OK),$(info Docker Compose $(COMPOSE_VERSION)),$(error Docker Compose 2.24.0 or newer is required (found $(or $(COMPOSE_VERSION),none))))
	$(COMPOSE) config --quiet

seed:
	$(COMPOSE) run --rm --build init node scripts/local-init.mjs seed

check:
	$(COMPOSE) run --build --rm --no-deps checks

gen:
	pnpm gen:api

smoke:
	pnpm test:local

reset:
	$(if $(filter $(PROJECT),$(CONFIRM)),,$(error This deletes all local data. Run: make reset CONFIRM=$(PROJECT)))
	$(info Deleting the local data of Compose project $(PROJECT) (its volumes only).)
	$(COMPOSE) down --volumes
	$(COMPOSE) up --build --detach --wait $(SERVICES)
