#!/usr/bin/env bash
# Test the upgrade migrations end to end.
#
# For each dialect:
#   1. Build a DB from the schema at the previous release (git tag) and stamp
#      versionMigrations with that version, like a real install on that version.
#   2. Fill it with data by running scratch/hydrate.ts against that release's code
#      (and/or a --seed SQL file), so data-dependent migrations get exercised.
#   3. Run the *current working tree's* server/setup/migrations{Sqlite,Pg}.ts against it.
#   4. Run it a second time, which should do nothing.
#   5. Build a fresh DB from the current schema and diff the two schemas.
#   6. Check no rows were lost.
#
# Usage:
#   scratch/migtest/test-migrations.sh [sqlite|pg|both] [options]
#
# Options:
#   --from <ref>           git ref to upgrade from (default: newest stable tag older than APP_VERSION)
#   --from-version <ver>   version to stamp in versionMigrations (default: derived from --from)
#   --hydrate <file.ts>    data script to run against the old code (default: scratch/hydrate.ts)
#   --no-hydrate           skip it
#   --seed <file.sql>      SQL applied to the old DB before migrating (use seed.sqlite.sql / seed.pg.sql
#                          for per-dialect files: --seed scratch/migtest/seed will pick them up)
#   --sqlite-db <file>     start sqlite from a copy of this existing db instead of the old schema
#                          (e.g. a backup from a real install)
#   --pg-url <url>         use an existing postgres server (a superuser URL; two databases
#                          migtest_migrated / migtest_fresh are dropped and recreated on it)
#                          instead of a throwaway docker container
#   --keep                 leave the docker postgres container running afterwards
#
# Artifacts (DBs, logs, schema snapshots) are left in scratch/migtest/.run/ for poking at.

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
WORK="$SCRIPT_DIR/.run"
export REPO

DIALECT="both"
FROM=""
FROM_VERSION=""
SEED=""
HYDRATE="$REPO/scratch/hydrate.ts"
SQLITE_DB=""
PG_URL=""
KEEP=0
PG_IMAGE="${PG_IMAGE:-postgres:17}"
MIGRATION_TIMEOUT="${MIGRATION_TIMEOUT:-300}"

while [[ $# -gt 0 ]]; do
    case "$1" in
        sqlite | pg | both) DIALECT="$1" ;;
        --from) FROM="$2"; shift ;;
        --from-version) FROM_VERSION="$2"; shift ;;
        --seed) SEED="$2"; shift ;;
        --hydrate) HYDRATE="$(realpath "$2")"; shift ;;
        --no-hydrate) HYDRATE="" ;;
        --sqlite-db) SQLITE_DB="$(realpath "$2")"; shift ;;
        --pg-url) PG_URL="$2"; shift ;;
        --keep) KEEP=1 ;;
        -h | --help) sed -n '2,/^$/p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) echo "unknown argument: $1" >&2; exit 2 ;;
    esac
    shift
done

if [[ -t 1 ]]; then
    RED=$'\e[31m' GREEN=$'\e[32m' YELLOW=$'\e[33m' BOLD=$'\e[1m' RESET=$'\e[0m'
else
    RED="" GREEN="" YELLOW="" BOLD="" RESET=""
fi
step() { echo; echo "${BOLD}==> $*${RESET}"; }
ok() { echo "${GREEN}  ✓ $*${RESET}"; }
warn() { echo "${YELLOW}  ! $*${RESET}"; }
fail() { echo "${RED}  ✗ $*${RESET}"; FAILED+=("$*"); }
die() { echo "${RED}$*${RESET}" >&2; exit 1; }
FAILED=()

cd "$REPO"
DRIZZLE_KIT="$REPO/node_modules/.bin/drizzle-kit"
TSX="$REPO/node_modules/.bin/tsx"
[[ -x "$TSX" && -x "$DRIZZLE_KIT" ]] || die "node_modules missing, run npm install first"

APP_VERSION="$(sed -nE 's/^export const APP_VERSION = "(.*)";/\1/p' server/lib/consts.ts)"

# newest X.Y.Z tag that sorts below APP_VERSION
if [[ -z "$FROM" ]]; then
    while read -r tag; do
        v="${tag#v}"
        [[ "$v" == "$APP_VERSION" ]] && continue
        if [[ "$(printf '%s\n%s\n' "$v" "$APP_VERSION" | sort -V | head -1)" == "$v" ]]; then
            FROM="$tag"
            break
        fi
    done < <(git tag --sort=-v:refname | grep -E '^v?[0-9]+\.[0-9]+\.[0-9]+$')
    [[ -n "$FROM" ]] || die "could not find a release tag older than $APP_VERSION; pass --from"
fi
git rev-parse --verify --quiet "$FROM^{commit}" >/dev/null || die "unknown git ref: $FROM"
if [[ -z "$FROM_VERSION" ]]; then
    if [[ "$FROM" =~ ^v?([0-9]+\.[0-9]+\.[0-9]+.*)$ ]]; then
        FROM_VERSION="${BASH_REMATCH[1]}"
    else
        die "--from $FROM is not a version tag; pass --from-version too"
    fi
fi

echo "${BOLD}Upgrade test: $FROM (stamped as $FROM_VERSION) -> working tree (APP_VERSION $APP_VERSION)${RESET}"

rm -rf "$WORK"
mkdir -p "$WORK/old"
# The old server tree lives under the repo so its imports resolve against
# node_modules. build.ts is generated, not tracked, so borrow the current one.
git archive "$FROM" server | tar -x -C "$WORK/old"
cp "$REPO/server/build.ts" "$WORK/old/server/build.ts"
# Old code runs on the current node_modules; shim imports whose shape changed.
grep -rlZ 'import yaml from "js-yaml"' "$WORK/old/server" |
    xargs -0r sed -i 's/import yaml from "js-yaml"/import * as yaml from "js-yaml"/'

seed_file() {
    local dialect="$1"
    [[ -z "$SEED" ]] && return
    if [[ -f "$SEED.$dialect.sql" ]]; then echo "$SEED.$dialect.sql"
    elif [[ -f "$SEED" ]]; then echo "$SEED"
    fi
}

# Latest version in the migrations list of the given file.
latest_migration() {
    grep -oE '\{ version: "[^"]+", run' "$1" | tail -1 | sed -E 's/.*"(.*)".*/\1/'
}

# drizzle-kit push from explicit flags so drizzle.config.ts is not involved.
push_schema() {
    local dialect="$1" schema="$2" url="$3" log="$4"
    "$DRIZZLE_KIT" push --dialect="$dialect" --schema="$schema" --url="$url" --force \
        </dev/null >"$log" 2>&1
}

# Run a migrations script in $dir (APP_PATH is relative to cwd, so config/
# resolves there). migrationsPg sleeps for a day on failure instead of
# exiting, so watch the log and kill it when it reports an error.
run_migrations() {
    local dir="$1" script="$2" log="$3"
    (
        cd "$dir" &&
            ENVIRONMENT=test NODE_ENV=test DISABLE_BACKUP_ON_MIGRATION=1 \
                TSX_TSCONFIG_PATH="$dir/tsconfig.json" \
                exec "$TSX" "$REPO/$script"
    ) >"$log" 2>&1 &
    local pid=$! waited=0
    while kill -0 "$pid" 2>/dev/null; do
        if grep -qE "Error running migrations|Migration process failed" "$log"; then
            sleep 1
            kill "$pid" 2>/dev/null
            wait "$pid" 2>/dev/null
            return 1
        fi
        if ((waited >= MIGRATION_TIMEOUT * 5)); then
            echo "[test-migrations] timed out after ${MIGRATION_TIMEOUT}s" >>"$log"
            kill "$pid" 2>/dev/null
            wait "$pid" 2>/dev/null
            return 1
        fi
        sleep 0.2
        ((waited++))
    done
    wait "$pid"
    local code=$?
    ((code == 0)) && grep -q "All migrations completed successfully" "$log"
}

# A tsconfig that points @server/* at a server tree and @server/db at the
# dialect under test, like `npm run set:<dialect>` does, without touching the
# working tree.
write_tsconfig() {
    local file="$1" server="$2" dialect="$3"
    cat >"$file" <<JSON
{
    "extends": "$REPO/tsconfig.json",
    "compilerOptions": {
        "paths": {
            "@server/db": ["$server/db/$dialect/index.ts"],
            "@server/*": ["$server/*"]
        }
    }
}
JSON
}

# A valid config.yml (importing the db pulls in the validated server config)
# plus tsconfigs for the current code and the old release's code.
write_config() {
    local dir="$1" dialect="$2"
    mkdir -p "$dir/config"
    write_tsconfig "$dir/tsconfig.json" "$REPO/server" "$dialect"
    write_tsconfig "$dir/tsconfig.old.json" "$WORK/old/server" "$dialect"
    sed -e 's/{{.DashboardDomain}}/pangolin.example.com/g' \
        -e 's/{{.BaseDomain}}/example.com/g' \
        -e 's/{{.Secret}}/migtest-secret-migtest-secret-migtest/g' \
        "$REPO/config/config.example.yml" >"$dir/config/config.yml"
    # some old migration scripts read repo files relative to cwd at import time
    ln -sfn "$REPO/server" "$dir/server"
}

# Run the hydrate script with the old release's code against the old DB.
hydrate() {
    local dir="$1"
    [[ -z "$HYDRATE" ]] && return 0
    [[ -f "$HYDRATE" ]] || { warn "hydrate script $HYDRATE not found, skipping"; return 0; }
    if (
        cd "$dir" &&
            NODE_ENV=test ENVIRONMENT=test TSX_TSCONFIG_PATH="$dir/tsconfig.old.json" \
                timeout "$MIGRATION_TIMEOUT" "$TSX" "$HYDRATE"
    ) >"$dir/hydrate.log" 2>&1; then
        ok "hydrated with ${HYDRATE#"$REPO"/} using $FROM code"
        grep "^hydrate: " "$dir/hydrate.log" | sed 's/^/    /'
        return 0
    else
        fail "hydrate failed ($dir/hydrate.log)"
        show_log "$dir/hydrate.log"
        return 1
    fi
}

compare_counts() {
    local dir="$1"
    step "Row counts before -> after migration"
    # growth is fine (versionMigrations, rows a migration backfills); loss is not
    local t before after same=0 rows=0 lost=0
    while IFS=$'\t' read -r t before; do
        ((before == 0)) && continue
        after="$(awk -F'\t' -v t="$t" '$1 == t { print $2 }' "$dir/counts.after.tsv")"
        if [[ -z "$after" ]]; then
            fail "$t: $before rows -> table gone"; lost=1
        elif ((after < before)); then
            fail "$t: $before -> $after rows"; lost=1
        elif ((after > before)); then
            echo "    $t: $before -> $after"
        else
            ((same++, rows += before))
        fi
    done <"$dir/counts.before.tsv"
    ((lost)) || ok "no rows lost ($same tables / $rows rows unchanged)"
}

show_log() {
    sed 's/^/    | /' "$1"
}

check_migration_runs() {
    local dir="$1" script="$2" versions_cmd="$3"
    local expected_latest
    expected_latest="$(latest_migration "$REPO/$script")"

    step "Running $script"
    if run_migrations "$dir" "$script" "$dir/migrate1.log"; then
        ok "migrations ran: $(sed -n 's/^Migrations to run: //p' "$dir/migrate1.log")"
    else
        fail "migration run failed"
        show_log "$dir/migrate1.log"
        return 1
    fi

    local recorded
    recorded="$(eval "$versions_cmd" | sort -V | tail -1)"
    if [[ "$recorded" == "$expected_latest" ]]; then
        ok "versionMigrations is at $recorded"
    else
        fail "versionMigrations latest is '$recorded', expected '$expected_latest'"
    fi

    step "Re-running $script (should be a no-op)"
    if run_migrations "$dir" "$script" "$dir/migrate2.log"; then
        if grep -qxE "Migrations to run: ?" "$dir/migrate2.log"; then
            ok "nothing to run"
        else
            fail "second run executed migrations again: $(sed -n 's/^Migrations to run: //p' "$dir/migrate2.log")"
        fi
    else
        fail "second migration run failed"
        show_log "$dir/migrate2.log"
    fi
}

compare_schemas() {
    local dir="$1"
    step "Comparing migrated schema to a fresh install of the current schema"
    if node "$SCRIPT_DIR/introspect.mjs" compare "$dir/schema.fresh.json" "$dir/schema.migrated.json" \
        >"$dir/schema.diff" 2>&1; then
        ok "schemas match"
    else
        fail "schema drift between migrated and fresh DB ($dir/schema.diff)"
        show_log "$dir/schema.diff"
    fi
}

test_sqlite() {
    local dir="$WORK/sqlite"
    local db="$dir/config/db/db.sqlite"
    mkdir -p "$dir/config/db"
    write_config "$dir" sqlite

    echo; echo "${BOLD}######## SQLite ########${RESET}"
    step "Creating $FROM_VERSION database"
    if [[ -n "$SQLITE_DB" ]]; then
        cp "$SQLITE_DB" "$db"
        ok "copied $SQLITE_DB (versions: $(sqlite3 "$db" 'SELECT group_concat(version, ", ") FROM versionMigrations'))"
    else
        if ! push_schema sqlite "$WORK/old/server/db/sqlite/schema" "$db" "$dir/push-old.log"; then
            fail "drizzle-kit push of old schema failed"; show_log "$dir/push-old.log"; return
        fi
        sqlite3 "$db" "INSERT INTO versionMigrations (version, executedAt) VALUES ('$FROM_VERSION', $(date +%s000));"
        ok "pushed $FROM schema to $db"
        hydrate "$dir" || return
    fi

    local seed
    seed="$(seed_file sqlite)"
    if [[ -n "$seed" ]]; then
        if sqlite3 -bail "$db" <"$seed" >"$dir/seed.log" 2>&1; then
            ok "applied seed $seed"
        else
            fail "seed $seed failed"; show_log "$dir/seed.log"; return
        fi
    fi
    node "$SCRIPT_DIR/introspect.mjs" dump sqlite "$db" >"$dir/schema.before.json"
    node "$SCRIPT_DIR/introspect.mjs" counts sqlite "$db" >"$dir/counts.before.tsv"
    cp "$db" "$dir/db.before.sqlite"

    check_migration_runs "$dir" server/setup/migrationsSqlite.ts \
        "sqlite3 '$db' 'SELECT version FROM versionMigrations'" || return

    if ! push_schema sqlite "$REPO/server/db/sqlite/schema" "$dir/fresh.sqlite" "$dir/push-fresh.log"; then
        fail "drizzle-kit push of current schema failed"; show_log "$dir/push-fresh.log"; return
    fi
    node "$SCRIPT_DIR/introspect.mjs" dump sqlite "$db" >"$dir/schema.migrated.json"
    node "$SCRIPT_DIR/introspect.mjs" dump sqlite "$dir/fresh.sqlite" >"$dir/schema.fresh.json"
    compare_schemas "$dir"

    node "$SCRIPT_DIR/introspect.mjs" counts sqlite "$db" >"$dir/counts.after.tsv"
    compare_counts "$dir"
}

PG_CONTAINER=""
cleanup() {
    if [[ -n "$PG_CONTAINER" ]]; then
        if ((KEEP)); then
            echo "postgres container left running: $PG_CONTAINER ($PG_URL)"
        else
            docker rm -f "$PG_CONTAINER" >/dev/null 2>&1
        fi
    fi
}
trap cleanup EXIT

start_pg() {
    if [[ -n "$PG_URL" ]]; then return; fi
    PG_CONTAINER="pangolin-migtest-$$"
    step "Starting $PG_IMAGE in docker ($PG_CONTAINER)"
    docker run -d --name "$PG_CONTAINER" -e POSTGRES_PASSWORD=postgres \
        -p 127.0.0.1::5432 "$PG_IMAGE" >/dev/null || die "docker run failed"
    local port
    port="$(docker port "$PG_CONTAINER" 5432/tcp | head -1 | sed 's/.*://')"
    PG_URL="postgresql://postgres:postgres@127.0.0.1:$port/postgres"
    for _ in $(seq 1 60); do
        # the image restarts postgres once after init, so require it to be up twice
        if psql "$PG_URL" -qtAc 'select 1' >/dev/null 2>&1 &&
            sleep 1 && psql "$PG_URL" -qtAc 'select 1' >/dev/null 2>&1; then
            ok "postgres up on port $port"
            return
        fi
        sleep 1
    done
    die "postgres did not come up"
}

pg_db_url() {
    # swap the database name in PG_URL
    echo "${PG_URL%/*}/$1"
}

test_pg() {
    local dir="$WORK/pg"
    write_config "$dir" pg
    echo; echo "${BOLD}######## Postgres ########${RESET}"
    start_pg

    local migrated fresh
    migrated="$(pg_db_url migtest_migrated)"
    fresh="$(pg_db_url migtest_fresh)"
    for name in migtest_migrated migtest_fresh; do
        PGOPTIONS="-c client_min_messages=warning" psql "$PG_URL" -qc "DROP DATABASE IF EXISTS $name WITH (FORCE)" -c "CREATE DATABASE $name" >/dev/null ||
            die "could not create database $name"
    done
    printf '\npostgres:\n    connection_string: "%s"\n' "$migrated" >>"$dir/config/config.yml"

    step "Creating $FROM_VERSION database"
    if ! push_schema postgresql "$WORK/old/server/db/pg/schema" "$migrated" "$dir/push-old.log"; then
        fail "drizzle-kit push of old schema failed"; show_log "$dir/push-old.log"; return
    fi
    psql "$migrated" -qc "INSERT INTO \"versionMigrations\" (version, \"executedAt\") VALUES ('$FROM_VERSION', $(date +%s000))" >/dev/null
    ok "pushed $FROM schema to migtest_migrated"
    hydrate "$dir" || return

    local seed
    seed="$(seed_file pg)"
    if [[ -n "$seed" ]]; then
        if psql "$migrated" -v ON_ERROR_STOP=1 -q -f "$seed" >"$dir/seed.log" 2>&1; then
            ok "applied seed $seed"
        else
            fail "seed $seed failed"; show_log "$dir/seed.log"; return
        fi
    fi
    node "$SCRIPT_DIR/introspect.mjs" dump pg "$migrated" >"$dir/schema.before.json"
    node "$SCRIPT_DIR/introspect.mjs" counts pg "$migrated" >"$dir/counts.before.tsv"

    check_migration_runs "$dir" server/setup/migrationsPg.ts \
        "psql '$migrated' -qtAc 'SELECT version FROM \"versionMigrations\"'" || return

    if ! push_schema postgresql "$REPO/server/db/pg/schema" "$fresh" "$dir/push-fresh.log"; then
        fail "drizzle-kit push of current schema failed"; show_log "$dir/push-fresh.log"; return
    fi
    node "$SCRIPT_DIR/introspect.mjs" dump pg "$migrated" >"$dir/schema.migrated.json"
    node "$SCRIPT_DIR/introspect.mjs" dump pg "$fresh" >"$dir/schema.fresh.json"
    compare_schemas "$dir"

    node "$SCRIPT_DIR/introspect.mjs" counts pg "$migrated" >"$dir/counts.after.tsv"
    compare_counts "$dir"
}

[[ "$DIALECT" == sqlite || "$DIALECT" == both ]] && test_sqlite
[[ "$DIALECT" == pg || "$DIALECT" == both ]] && test_pg

echo
if ((${#FAILED[@]})); then
    echo "${RED}${BOLD}FAILED (${#FAILED[@]}):${RESET}"
    for f in "${FAILED[@]}"; do echo "${RED}  - $f${RESET}"; done
    echo "Artifacts in $WORK"
    exit 1
fi
echo "${GREEN}${BOLD}All migration checks passed.${RESET} Artifacts in $WORK"
