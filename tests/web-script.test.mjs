import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { after, test } from "node:test";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "darox-https-test-"));
const binaryDirectory = join(temporaryDirectory, "bin");
const fakeCaddy = join(binaryDirectory, "caddy");
mkdirSync(binaryDirectory);
const webRoot = join(temporaryDirectory, "out");
mkdirSync(webRoot);
writeFileSync(join(webRoot, "index.html"), "test");
writeFileSync(
  fakeCaddy,
  `#!/usr/bin/env bash
printf 'addresses=%s\nmanager=%s\nweb=%s\nhttp_import=%s\nargs=%s\n' \
  "$DAROX_HTTPS_ADDRESSES" "$DAROX_MANAGER_UPSTREAM" "$DAROX_WEB_ROOT" "$DAROX_HTTP_IMPORT" "$*"
`,
);
chmodSync(fakeCaddy, 0o755);

after(() => rmSync(temporaryDirectory, { recursive: true, force: true }));

const run = (arguments_, environment = {}) =>
  spawnSync("bash", ["scripts/web.sh", ...arguments_], {
    cwd: new URL("..", import.meta.url),
    encoding: "utf8",
    env: {
      ...process.env,
      DAROX_WEB_ROOT: webRoot,
      ...environment,
      PATH: `${binaryDirectory}:${process.env.PATH}`,
    },
  });

test("Web script configures certificates for multiple addresses and the static root", () => {
  const result = run([
    "darox.example",
    "192.168.1.20:8443",
    "--manager",
    "http://manager.lan:3145",
  ]);

  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /addresses=darox\.example:3143, 192\.168\.1\.20:8443/,
  );
  assert.doesNotMatch(result.stdout, /http:\/\/darox\.example:3140/);
  assert.match(result.stdout, /^http_import=$/m);
  assert.match(result.stdout, /manager=http:\/\/manager\.lan:3145/);
  assert.ok(result.stdout.includes(`web=${webRoot}`));
  assert.match(
    result.stdout,
    /args=run --config .*\/scripts\/Caddyfile --adapter caddyfile/,
  );
});

test("Web script enables cleartext HTTP on port 3140 only with --http", () => {
  const result = run(["darox.example", "192.168.1.20:8443", "--http"]);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^http_import=import darox_http$/m);
  assert.match(result.stdout, /http:\/\/darox\.example:3140/);
  assert.match(result.stdout, /http:\/\/192\.168\.1\.20:3140/);
  assert.match(result.stdout, /https:\/\/darox\.example:3143/);
});

test("Web script allows HTTPS on port 3140 unless --http uses it", () => {
  const result = run(["darox.example:3140"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /https:\/\/darox\.example:3140/);

  const conflict = run(["darox.example:3140", "--http"]);
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /HTTPS port 3140 conflicts with --http/);
});

test("Web script keeps the Manager environment upstream as the default", () => {
  const result = run(["darox.example"], {
    DAROX_MANAGER_UPSTREAM: "manager.env:4145",
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /manager=manager\.env:4145/);
});

test("Web script rejects missing addresses and invalid ports", () => {
  const missing = run(["--manager", "manager.lan:3145"]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /At least one host or IP address is required/);

  const invalidPort = run(["darox.example:70000"]);
  assert.equal(invalidPort.status, 1);
  assert.match(invalidPort.stderr, /expected a value from 1 to 65535/);
});
