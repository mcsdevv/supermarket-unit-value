const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Writable } = require("node:stream");

const REPO_ROOT = path.join(__dirname, "..");

let execPlugin = null;
let lodashTemplate = null;
test.before(async () => {
  const execModule = await import("../node_modules/@semantic-release/exec/lib/exec.js");
  execPlugin = execModule.default;
  const lodashModule = await import("../node_modules/lodash-es/template.js");
  lodashTemplate = lodashModule.default;
});

function execPluginConfig() {
  const releaserc = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, ".releaserc.json"), "utf8"));
  const plugin = releaserc.plugins.find((entry) => entry[0] === "@semantic-release/exec");
  assert.ok(plugin, "@semantic-release/exec plugin not found in .releaserc.json");
  return plugin[1];
}

function sinkStream() {
  return new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
}

// The exec plugin templates every command with lodash template() first.
// The successCmd therefore must not use `${...}` shell syntax.
// Default-value expansions throw a SyntaxError there.
// That happens after the GitHub release has already been created.
test("successCmd from .releaserc.json writes released=true to GITHUB_OUTPUT", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "semantic-release-exec-test-"));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const outputPath = path.join(dir, "github-output");
  const { successCmd } = execPluginConfig();

  await execPlugin(
    "successCmd",
    { successCmd },
    {
      cwd: REPO_ROOT,
      env: { ...process.env, GITHUB_OUTPUT: outputPath },
      stdout: sinkStream(),
      stderr: sinkStream(),
      logger: { log() {} },
    },
  );

  assert.equal(fs.readFileSync(outputPath, "utf8"), "released=true\n");
});

// The prepareCmd legitimately interpolates `${nextRelease.version}` via lodash.
// Rendering it through template() must keep working.
test("prepareCmd from .releaserc.json still renders through lodash template", () => {
  const { prepareCmd } = execPluginConfig();
  const rendered = lodashTemplate(prepareCmd)({
    config: { prepareCmd },
    nextRelease: { version: "1.2.3" },
  });
  assert.match(rendered, /update-manifest-version\.mjs 1\.2\.3/);
  assert.match(rendered, /zip -r \.\.\/supermarket-unit-value\.zip/);
});
