const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

let lib = null;
test.before(async () => {
  lib = await import("../scripts/publish-chrome-web-store.mjs");
});

const PUBLISHER_ID = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
const TOKEN = "test-access-token-do-not-print";
const CONFIGURED_ENV = {
  CWS_PUBLISHER_ID: PUBLISHER_ID,
  CWS_WORKLOAD_IDENTITY_PROVIDER:
    "projects/123/locations/global/workloadIdentityPools/github-actions/providers/github",
  CWS_SERVICE_ACCOUNT:
    "chrome-web-store-publisher@supermarket-unit-value-cws.iam.gserviceaccount.com",
  CWS_ACCESS_TOKEN: TOKEN,
};
const ITEM = `publishers/${PUBLISHER_ID}/items/${"gceceldpgcapcbmbjffgflinapgcmggc"}`;

function stubFetch(responses) {
  const queue = [...responses];
  const calls = [];
  const fetchFn = async (url, options) => {
    calls.push({ url, options });
    if (queue.length === 0) {
      throw new Error(`Unexpected fetch call: ${url}`);
    }
    const next = queue.shift();
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      text: async () => (typeof next.body === "string" ? next.body : JSON.stringify(next.body)),
    };
  };
  return { calls, fetchFn };
}

function clientFor(fetchFn) {
  return {
    fetchFn,
    token: TOKEN,
    publisherId: PUBLISHER_ID,
    extensionId: lib.EXTENSION_ID,
    baseUrl: lib.API_BASE_URL,
  };
}

function captureLogger() {
  const lines = [];
  const record =
    (level) =>
    (...args) =>
      lines.push(`${level}: ${args.join(" ")}`);
  return { lines, log: record("log"), warn: record("warn"), error: record("error") };
}

function statusBody(overrides = {}) {
  return {
    publishedItemRevisionStatus: {
      state: "PUBLISHED",
      distributionChannels: [{ deployPercentage: 100, crxVersion: "1.4.3" }],
    },
    submittedItemRevisionStatus: {
      state: "PENDING_REVIEW",
      distributionChannels: [{ deployPercentage: 100, crxVersion: "1.4.3" }],
    },
    lastAsyncUploadState: "SUCCEEDED",
    ...overrides,
  };
}

function apiErrorBody(message, reason) {
  return {
    error: {
      code: 400,
      message,
      status: "FAILED_PRECONDITION",
      details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason }],
    },
  };
}

async function withTempZip(contents, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cws-publish-test-"));
  const zipPath = path.join(dir, "extension.zip");
  fs.writeFileSync(zipPath, contents);
  try {
    return await fn(zipPath);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("getPublishingConfig distinguishes unconfigured, partial, and configured", () => {
  assert.deepEqual(lib.getPublishingConfig({}), {
    state: "unconfigured",
    missing: lib.REQUIRED_VARIABLES,
    publisherId: "",
    extensionId: "gceceldpgcapcbmbjffgflinapgcmggc",
  });
  assert.equal(lib.getPublishingConfig({ CWS_PUBLISHER_ID: PUBLISHER_ID }).state, "partial");
  const configured = lib.getPublishingConfig(CONFIGURED_ENV);
  assert.equal(configured.state, "configured");
  assert.equal(configured.publisherId, PUBLISHER_ID);
});

test("formatApiError surfaces the API message and machine-readable reason", () => {
  const formatted = lib.formatApiError(
    400,
    JSON.stringify(
      apiErrorBody(
        "Your publisher account is missing required information.",
        "PUBLISHER_CONDITION_NOT_MET",
      ),
    ),
  );
  assert.match(formatted, /HTTP 400/);
  assert.match(formatted, /PUBLISHER_CONDITION_NOT_MET/);
  assert.match(formatted, /missing required information/);
  assert.match(lib.formatApiError(502, "bad gateway upstream"), /502.*bad gateway/);
});

test("fetchStatus calls the v2 status endpoint with the access token", async () => {
  const { calls, fetchFn } = stubFetch([{ status: 200, body: statusBody() }]);
  const status = await lib.fetchStatus(clientFor(fetchFn));
  assert.equal(status.lastAsyncUploadState, "SUCCEEDED");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://chromewebstore.googleapis.com/v2/${ITEM}:fetchStatus`);
  assert.equal(calls[0].options.method, "GET");
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${TOKEN}`);
});

test("uploadPackage POSTs the zip bytes to the v2 upload endpoint", async () => {
  const zipBytes = Buffer.from("fake zip bytes");
  const { calls, fetchFn } = stubFetch([
    { status: 200, body: { uploadState: "SUCCEEDED", crxVersion: "1.4.4" } },
  ]);
  await lib.uploadPackage(clientFor(fetchFn), zipBytes);
  assert.equal(calls[0].url, `https://chromewebstore.googleapis.com/upload/v2/${ITEM}:upload`);
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers["Content-Type"], "application/zip");
  assert.equal(calls[0].options.body, zipBytes);
});

test("publishItem submits with DEFAULT_PUBLISH at 100 percent", async () => {
  const { calls, fetchFn } = stubFetch([
    { status: 200, body: { state: "PENDING_REVIEW", warningInfo: { warnings: [] } } },
  ]);
  await lib.publishItem(clientFor(fetchFn));
  assert.equal(calls[0].url, `https://chromewebstore.googleapis.com/v2/${ITEM}:publish`);
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    publishType: "DEFAULT_PUBLISH",
    deployInfos: [{ deployPercentage: 100 }],
    skipReview: false,
    blockOnWarnings: false,
  });
});

test("publishPackage uploads then publishes when the upload finishes immediately", async () => {
  const { calls, fetchFn } = stubFetch([
    { status: 200, body: { uploadState: "SUCCEEDED", crxVersion: "1.4.4" } },
    { status: 200, body: { state: "PENDING_REVIEW" } },
  ]);
  const result = await lib.publishPackage(clientFor(fetchFn), Buffer.from("zip"), {
    sleep: async () => {},
  });
  assert.equal(result.published.state, "PENDING_REVIEW");
  assert.deepEqual(
    calls.map((call) => call.url),
    [
      `https://chromewebstore.googleapis.com/upload/v2/${ITEM}:upload`,
      `https://chromewebstore.googleapis.com/v2/${ITEM}:publish`,
    ],
  );
});

test("publishPackage polls fetchStatus while the upload is in progress", async () => {
  const { calls, fetchFn } = stubFetch([
    { status: 200, body: { uploadState: "UPLOAD_IN_PROGRESS" } },
    { status: 200, body: statusBody({ lastAsyncUploadState: "IN_PROGRESS" }) },
    { status: 200, body: statusBody() },
    { status: 200, body: { state: "PENDING_REVIEW" } },
  ]);
  let sleeps = 0;
  await lib.publishPackage(clientFor(fetchFn), Buffer.from("zip"), {
    sleep: async () => {
      sleeps += 1;
    },
  });
  assert.equal(sleeps, 2);
  assert.equal(calls.length, 4);
  assert.match(calls[3].url, /:publish$/);
});

test("publishPackage fails when the upload state is FAILED and never submits", async () => {
  const { calls, fetchFn } = stubFetch([{ status: 200, body: { uploadState: "FAILED" } }]);
  await assert.rejects(
    lib.publishPackage(clientFor(fetchFn), Buffer.from("zip"), { sleep: async () => {} }),
    /upload failed.*FAILED/,
  );
  assert.equal(calls.length, 1);
});

test("publishPackage fails when the upload never finishes", async () => {
  const { fetchFn } = stubFetch([
    { status: 200, body: { uploadState: "UPLOAD_IN_PROGRESS" } },
    { status: 200, body: statusBody({ lastAsyncUploadState: "IN_PROGRESS" }) },
    { status: 200, body: statusBody({ lastAsyncUploadState: "IN_PROGRESS" }) },
  ]);
  await assert.rejects(
    lib.publishPackage(clientFor(fetchFn), Buffer.from("zip"), {
      sleep: async () => {},
      pollAttempts: 2,
    }),
    /did not finish/,
  );
});

test("publishPackage surfaces the API error when an earlier version is still in review", async () => {
  const { fetchFn } = stubFetch([
    { status: 200, body: { uploadState: "SUCCEEDED", crxVersion: "1.4.4" } },
    {
      status: 400,
      body: apiErrorBody("A previous submission is still pending review.", "NOT_UPDATEABLE"),
    },
  ]);
  await assert.rejects(
    lib.publishPackage(clientFor(fetchFn), Buffer.from("zip"), { sleep: async () => {} }),
    /NOT_UPDATEABLE.*still pending review|still pending review.*NOT_UPDATEABLE/s,
  );
});

test("uploadPackage surfaces HTTP errors instead of returning them as success", async () => {
  const { fetchFn } = stubFetch([
    {
      status: 403,
      body: apiErrorBody("Request had insufficient authentication scopes.", "PERMISSION_DENIED"),
    },
  ]);
  await assert.rejects(
    lib.uploadPackage(clientFor(fetchFn), Buffer.from("zip")),
    /HTTP 403.*PERMISSION_DENIED/,
  );
});

test("main skips automatic publishing with a warning until setup is done", async () => {
  const logger = captureLogger();
  const { calls, fetchFn } = stubFetch([]);
  const code = await lib.main({
    argv: ["--publish", "--zip", "/nonexistent/extension.zip"],
    env: {},
    fetchFn,
    logger,
  });
  assert.equal(code, 0);
  assert.equal(calls.length, 0);
  assert.match(logger.lines.join("\n"), /::warning::Chrome Web Store publishing is not configured/);
});

test("main fails loud on partial configuration instead of silently skipping", async () => {
  const logger = captureLogger();
  const { calls, fetchFn } = stubFetch([]);
  const code = await lib.main({
    argv: ["--publish", "--zip", "extension.zip"],
    env: { CWS_PUBLISHER_ID: PUBLISHER_ID },
    fetchFn,
    logger,
  });
  assert.equal(code, 1);
  assert.equal(calls.length, 0);
  assert.match(logger.lines.join("\n"), /CWS_WORKLOAD_IDENTITY_PROVIDER/);
  assert.match(logger.lines.join("\n"), /CWS_SERVICE_ACCOUNT/);
});

test("main --check fails when publishing was never configured, without uploading", async () => {
  const logger = captureLogger();
  const { calls, fetchFn } = stubFetch([]);
  const code = await lib.main({
    argv: ["--check", "--manual"],
    env: {},
    fetchFn,
    logger,
  });
  assert.equal(code, 1);
  assert.equal(calls.length, 0);
});

test("main --check verifies credentials and reports versions without printing the token", async () => {
  const logger = captureLogger();
  const { calls, fetchFn } = stubFetch([{ status: 200, body: statusBody() }]);
  const code = await lib.main({
    argv: ["--check", "--manual"],
    env: CONFIGURED_ENV,
    fetchFn,
    logger,
  });
  assert.equal(code, 0);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /:fetchStatus$/);
  const output = logger.lines.join("\n");
  assert.match(output, /Published: version 1\.4\.3 \(PUBLISHED\)/);
  assert.match(output, /Submitted: version 1\.4\.3 \(PENDING_REVIEW\)/);
  assert.ok(!output.includes(TOKEN), "token must never be printed");
});

test("main --check reports API failures and returns 1", async () => {
  const logger = captureLogger();
  const { fetchFn } = stubFetch([
    { status: 401, body: apiErrorBody("Invalid Credentials", "UNAUTHENTICATED") },
  ]);
  const code = await lib.main({
    argv: ["--check", "--manual"],
    env: CONFIGURED_ENV,
    fetchFn,
    logger,
  });
  assert.equal(code, 1);
  assert.match(logger.lines.join("\n"), /UNAUTHENTICATED/);
});

test("main --publish uploads the zip and submits it for review", async () => {
  await withTempZip("fake zip bytes", async (zipPath) => {
    const logger = captureLogger();
    const { calls, fetchFn } = stubFetch([
      { status: 200, body: { uploadState: "SUCCEEDED", crxVersion: "1.4.4" } },
      {
        status: 200,
        body: {
          state: "PENDING_REVIEW",
          warningInfo: {
            warnings: [
              {
                reason: "EXAMPLE_WARNING_REASON",
                description: "The package could not be fully validated.",
              },
            ],
          },
        },
      },
    ]);
    const code = await lib.main({
      argv: ["--publish", "--zip", zipPath, "--tag", "v1.4.4", "--manual"],
      env: CONFIGURED_ENV,
      fetchFn,
      logger,
      sleep: async () => {},
    });
    assert.equal(code, 0);
    assert.equal(calls.length, 2);
    const output = logger.lines.join("\n");
    assert.match(output, /Uploaded to Chrome Web Store: version 1\.4\.4/);
    assert.match(output, /Submitted for review: PENDING_REVIEW \(tag v1\.4\.4\)/);
    assert.match(
      output,
      /Chrome Web Store warning \(EXAMPLE_WARNING_REASON\): The package could not be fully validated\./,
    );
    assert.ok(!output.includes(TOKEN), "token must never be printed");
  });
});

test("main --publish fails before any API call when the zip is missing or empty", async () => {
  const logger = captureLogger();
  const { calls, fetchFn } = stubFetch([]);
  const missingCode = await lib.main({
    argv: ["--publish", "--zip", "/nonexistent/extension.zip"],
    env: CONFIGURED_ENV,
    fetchFn,
    logger,
  });
  assert.equal(missingCode, 1);

  await withTempZip("", async (zipPath) => {
    const emptyCode = await lib.main({
      argv: ["--publish", "--zip", zipPath],
      env: CONFIGURED_ENV,
      fetchFn,
      logger,
    });
    assert.equal(emptyCode, 1);
    assert.match(logger.lines.join("\n"), /empty/);
  });
  assert.equal(calls.length, 0);
});

test("main fails when configured but the access token is missing", async () => {
  const logger = captureLogger();
  const { calls, fetchFn } = stubFetch([]);
  const withoutToken = { ...CONFIGURED_ENV };
  delete withoutToken.CWS_ACCESS_TOKEN;
  const code = await lib.main({
    argv: ["--check", "--manual"],
    env: withoutToken,
    fetchFn,
    logger,
  });
  assert.equal(code, 1);
  assert.equal(calls.length, 0);
  assert.match(logger.lines.join("\n"), /CWS_ACCESS_TOKEN is empty/);
});

test("main rejects invalid arguments and network failures with exit code 1", async () => {
  const logger = captureLogger();
  assert.equal(
    await lib.main({ argv: [], env: CONFIGURED_ENV, fetchFn: stubFetch([]).fetchFn, logger }),
    1,
  );
  assert.equal(
    await lib.main({
      argv: ["--publish"],
      env: CONFIGURED_ENV,
      fetchFn: stubFetch([]).fetchFn,
      logger,
    }),
    1,
  );
  assert.equal(
    await lib.main({
      argv: ["--publish", "--zip", "x.zip", "--tag", "tomorrow"],
      env: CONFIGURED_ENV,
      fetchFn: stubFetch([]).fetchFn,
      logger,
    }),
    1,
  );

  const failingFetch = async () => {
    throw new Error("socket hang up");
  };
  const code = await lib.main({
    argv: ["--check", "--manual"],
    env: CONFIGURED_ENV,
    fetchFn: failingFetch,
    logger,
  });
  assert.equal(code, 1);
  assert.match(logger.lines.join("\n"), /socket hang up/);
});

test("summarizeStatus reads published and submitted versions", () => {
  assert.deepEqual(lib.summarizeStatus(statusBody()), {
    publishedVersion: "1.4.3",
    publishedState: "PUBLISHED",
    submittedVersion: "1.4.3",
    submittedState: "PENDING_REVIEW",
  });
  assert.deepEqual(lib.summarizeStatus({}), {
    publishedVersion: null,
    publishedState: null,
    submittedVersion: null,
    submittedState: null,
  });
});
