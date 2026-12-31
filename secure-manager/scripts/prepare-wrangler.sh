#!/usr/bin/env bash
# Keep the official Wrangler version; patch only its pinned vulnerable ws dependency.
# Remove this temporary override only after an upstream release passes the same audit.
set -euo pipefail
: "${RUNNER_TEMP:?Missing isolated runner temporary directory}"
tool_dir="$RUNNER_TEMP/shift-wrangler"
mkdir -p "$tool_dir"
test ! -e "$tool_dir/package.json" || { echo 'Refusing non-fresh deployment tooling directory.' >&2; exit 1; }
cat > "$tool_dir/package.json" <<'JSON'
{"name":"shift-manager-deploy-tool","private":true,"dependencies":{"wrangler":"4.176.1"},"overrides":{"miniflare":{"ws":"8.23.2"}}}
JSON
npm install --prefix "$tool_dir" --ignore-scripts --no-fund --save-exact --registry=https://registry.npmjs.org
# Check the actual installed dependency, not just the override declaration.
npm ls --prefix "$tool_dir" wrangler miniflare ws
node - "$tool_dir" <<'JS'
const assert=require('node:assert/strict');
const {createRequire}=require('node:module');
const {join}=require('node:path');
const root=process.argv[2];
const req=createRequire(join(root,'node_modules/miniflare/package.json'));
assert.equal(req('ws/package.json').version,'8.23.2');
assert.equal(require(join(root,'node_modules/wrangler/package.json')).version,'4.176.1');
JS
npm audit --prefix "$tool_dir" --audit-level=moderate --registry=https://registry.npmjs.org
WRANGLER_SEND_METRICS=false "$tool_dir/node_modules/.bin/wrangler" --version
