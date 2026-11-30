# GOLEM_REPO: a golem checkout with a .venv, used only by test-workflows (read-only).
golem_repo := env("GOLEM_REPO", "../golem")

# GOLEM_BIN: the golem command that has `serve` (measure, check). Default `golem`. A golem that is not
# released yet runs from a checkout: GOLEM_BIN="bun /path/to/golem/packages/cli/src/main.ts".
golem_bin := env("GOLEM_BIN", "golem")

# Spend cap of one `just measure` run, in dollars. Set MEASURE_MAX_USD to change it.
measure_max_usd := env("MEASURE_MAX_USD", "1")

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

# Neutral input; change it with: just try-mcp "data engineer" Brno. No model; a few polite requests per site.
# On a served golem when GOLEM_URL and GOLEM_KEY (or GOLEM_KEY_FILE) are set, after the socket.
# Run mcp_scout once against the two real job sites: on the local golem daemon's socket, then on a served golem.
try-mcp role="data engineer" place="Brno":
    #!/usr/bin/env bash
    set -euo pipefail
    input="$(mktemp /tmp/nm-mcp.XXXXXX)"
    trap 'rm -f "$input"' EXIT
    printf '{"roles":["%s"],"place":"%s","remote":false,"searches":1,"reads":1,"sites":["startupjobs","hitprace"]}\n' "{{role}}" "{{place}}" > "$input"
    echo "--- socket (golem daemon on this Mac; the folder must be trusted, see golem/README.md)"
    env -u GOLEM_URL -u GOLEM_KEY -u GOLEM_KEY_FILE bun server/golem/try.ts mcp_scout "$input" || echo "socket run failed (see above)"
    if [ -n "${GOLEM_URL:-}" ]; then
        echo "--- golem serve at $GOLEM_URL"
        bun server/golem/try.ts mcp_scout "$input"
    else
        echo "--- golem serve skipped: GOLEM_URL is not set (see golem/README.md)"
    fi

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

# Exit 0 when every set passes. Needs the model's key (ANTHROPIC_API_KEY). Example: just measure --set safety
# Run the Measure sets (golem/measure/*.toml) on a real model, with a spend cap. COSTS MONEY.
measure *args:
    #!/usr/bin/env bash
    set -euo pipefail
    if ! {{golem_bin}} --help 2>&1 | grep -q 'serve measure'; then
        echo "No golem with 'serve measure' found. Set GOLEM_BIN, for example GOLEM_BIN=\"bun /path/to/golem/packages/cli/src/main.ts\"." >&2
        exit 2
    fi
    GOLEM_APP="{{justfile_directory()}}/golem" {{golem_bin}} serve measure --max-usd {{measure_max_usd}} {{args}}

# Skips with a line when golem has no `serve` command (set GOLEM_BIN, see the top of this file).
# Check that the Measure sets load and name real agents and workflows. Calls no model.
serve-check:
    #!/usr/bin/env bash
    set -euo pipefail
    if ! {{golem_bin}} --help 2>&1 | grep -q 'serve check'; then
        echo "serve-check skipped: no golem with 'serve check' (set GOLEM_BIN to run it)."
        exit 0
    fi
    scratch="$(mktemp -d /tmp/nm.XXXXXX)"
    trap 'rm -rf "$scratch"' EXIT
    GOLEM_APP="{{justfile_directory()}}/golem" GOLEM_HOME="$scratch/home" GOLEM_RUN="$scratch/r" \
      ANTHROPIC_API_KEY="${ANTHROPIC_API_KEY:-placeholder}" {{golem_bin}} serve check

# Typecheck, lint, tests, and the Measure sets' check.
check:
    pnpm typecheck
    pnpm lint
    pnpm test
    just serve-check
