# GOLEM_REPO: a golem checkout with a .venv, used only by test-workflows (read-only).
golem_repo := env("GOLEM_REPO", "../golem")

# Vite dev server, /api proxied to the Bun server (start `just run` first).
dev:
    pnpm dev

# Build the page and serve it on http://127.0.0.1:4747.
run:
    pnpm build
    bun server/main.ts

# Run one workflow and print its output: just try intake cv.json. On the local golem daemon, or on a
# served golem when GOLEM_URL and GOLEM_KEY (or GOLEM_KEY_FILE) are set.
try workflow input:
    bun server/golem/try.ts {{workflow}} {{input}}

# Read the feeds once into the database: just ingest, or just ingest --companies 40 --feeds greenhouse,remotive
ingest *args:
    bun server/ingest.ts {{args}}

# TypeScript tests: vitest for the page, bun test for the server.
test:
    pnpm test

# The workflows against golem's daemon code and a scripted model. Needs a golem checkout with a .venv.
test-workflows:
    PYTHONPATH={{golem_repo}}/packages/daemon:{{golem_repo}}/packages/protocol \
      {{golem_repo}}/.venv/bin/python -m pytest -c tests/workflows/pytest.ini --rootdir=tests/workflows tests/workflows -q -p no:cacheprovider

# Typecheck, lint, tests.
check:
    pnpm typecheck
    pnpm lint
    pnpm test
