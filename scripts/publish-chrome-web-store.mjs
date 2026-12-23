import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const EXTENSION_ID = "gceceldpgcapcbmbjffgflinapgcmggc";
export const API_BASE_URL = "https://chromewebstore.googleapis.com";
export const REQUIRED_VARIABLES = [
  "CWS_PUBLISHER_ID",
  "CWS_WORKLOAD_IDENTITY_PROVIDER",
  "CWS_SERVICE_ACCOUNT",
];

const SUCCESS_STATES = new Set(["SUCCEEDED", "SUCCESS"]);
const FAILURE_STATES = new Set(["FAILED", "FAILURE"]);
const DEFAULT_POLL_ATTEMPTS = 12;
const DEFAULT_POLL_INTERVAL_MS = 5000;
const USAGE =
  "Usage: publish-chrome-web-store.mjs (--check | --publish --zip <path> [--tag <tag>]) [--manual]";

export function getPublishingConfig(env = {}) {
  const missing = REQUIRED_VARIABLES.filter((name) => !env[name]?.trim());
  const presentCount = REQUIRED_VARIABLES.length - missing.length;
  const state =
    missing.length === 0 ? "configured" : presentCount === 0 ? "unconfigured" : "partial";
  return {
    state,
    missing,
    publisherId: env.CWS_PUBLISHER_ID?.trim() ?? "",
    extensionId: env.CWS_EXTENSION_ID?.trim() || EXTENSION_ID,
  };
}

export function formatApiError(status, bodyText) {
  const snippet = bodyText?.trim().slice(0, 300) ?? "";
  let parsed = null;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return `Chrome Web Store API error (HTTP ${status})${snippet ? `: ${snippet}` : ""}`;
  }
  const apiError = parsed?.error;
  if (!apiError) {
    return `Chrome Web Store API error (HTTP ${status}): ${snippet}`;
  }
  const reasons = (apiError.details ?? [])
    .filter((detail) => detail?.reason)
    .map((detail) => detail.reason);
  const reasonText = reasons.length > 0 ? ` [${reasons.join(", ")}]` : "";
  const statusText = apiError.status ? ` ${apiError.status}` : "";
  return `Chrome Web Store API error (HTTP ${status}${statusText}): ${apiError.message ?? "unknown error"}${reasonText}`;
}

function itemResource(client) {
  return `publishers/${encodeURIComponent(client.publisherId)}/items/${encodeURIComponent(client.extensionId)}`;
}

async function requestJson(client, path, options = {}) {
  let response = null;
  try {
    response = await client.fetchFn(`${client.baseUrl}${path}`, options);
  } catch (error) {
    throw new Error(`Chrome Web Store API request failed: ${error.message}`, { cause: error });
  }
  const bodyText = await response.text();
  if (!response.ok) {
    throw new Error(formatApiError(response.status, bodyText));
  }
  try {
    return JSON.parse(bodyText);
  } catch {
    throw new Error(
      `Chrome Web Store API returned invalid JSON (HTTP ${response.status}): ${bodyText.trim().slice(0, 300)}`,
    );
  }
}

function authHeaders(client, extra = {}) {
  return { Authorization: `Bearer ${client.token}`, ...extra };
}

export async function fetchStatus(client) {
  return requestJson(client, `/v2/${itemResource(client)}:fetchStatus`, {
    method: "GET",
    headers: authHeaders(client),
  });
}

export async function uploadPackage(client, zipBytes) {
  return requestJson(client, `/upload/v2/${itemResource(client)}:upload`, {
    method: "POST",
    headers: authHeaders(client, { "Content-Type": "application/zip" }),
    body: zipBytes,
  });
}

export async function publishItem(client) {
  return requestJson(client, `/v2/${itemResource(client)}:publish`, {
    method: "POST",
    headers: authHeaders(client, { "Content-Type": "application/json" }),
    body: JSON.stringify({
      publishType: "DEFAULT_PUBLISH",
      deployInfos: [{ deployPercentage: 100 }],
      skipReview: false,
      blockOnWarnings: false,
    }),
  });
}

export function summarizeStatus(status) {
  const channelOf = (revision) => revision?.distributionChannels?.[0];
  const published = channelOf(status?.publishedItemRevisionStatus);
  const submitted = channelOf(status?.submittedItemRevisionStatus);
  return {
    publishedVersion: published?.crxVersion ?? null,
    publishedState: status?.publishedItemRevisionStatus?.state ?? null,
    submittedVersion: submitted?.crxVersion ?? null,
    submittedState: status?.submittedItemRevisionStatus?.state ?? null,
  };
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function publishPackage(client, zipBytes, options = {}) {
  const sleep = options.sleep ?? defaultSleep;
  const pollAttempts = options.pollAttempts ?? DEFAULT_POLL_ATTEMPTS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;

  const upload = await uploadPackage(client, zipBytes);
  if (FAILURE_STATES.has(upload.uploadState)) {
    throw new Error(`Chrome Web Store upload failed (uploadState: ${upload.uploadState})`);
  }
  if (!SUCCESS_STATES.has(upload.uploadState)) {
    let finished = false;
    let lastState = upload.uploadState;
    for (let attempt = 0; attempt < pollAttempts && !finished; attempt++) {
      await sleep(pollIntervalMs);
      const status = await fetchStatus(client);
      lastState = status.lastAsyncUploadState;
      if (SUCCESS_STATES.has(lastState)) {
        finished = true;
      } else if (FAILURE_STATES.has(lastState)) {
        throw new Error(`Chrome Web Store upload failed (lastAsyncUploadState: ${lastState})`);
      }
    }
    if (!finished) {
      throw new Error(
        `Chrome Web Store upload did not finish within ${pollAttempts} status checks (last state: ${lastState ?? "unknown"})`,
      );
    }
  }

  const published = await publishItem(client);
  return { upload, published };
}

function parseArgs(argv) {
  const options = { mode: null, zip: null, tag: null, manual: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--check") {
      options.mode = "check";
    } else if (arg === "--publish") {
      options.mode = "publish";
    } else if (arg === "--manual") {
      options.manual = true;
    } else if (arg === "--zip" || arg === "--tag") {
      const value = argv[++index];
      if (!value) {
        throw new Error(`${USAGE}\nMissing value for ${arg}.`);
      }
      options[arg === "--zip" ? "zip" : "tag"] = value;
    } else {
      throw new Error(`${USAGE}\nUnknown argument: ${arg}`);
    }
  }
  if (!options.mode) {
    throw new Error(`${USAGE}\nOne of --check or --publish is required.`);
  }
  if (options.mode === "publish" && !options.zip) {
    throw new Error(`${USAGE}\n--zip <path> is required with --publish.`);
  }
  if (options.tag && options.mode !== "publish") {
    throw new Error(`${USAGE}\n--tag is only valid with --publish.`);
  }
  if (options.tag && !/^v?\d+\.\d+\.\d+$/.test(options.tag)) {
    throw new Error(`${USAGE}\nInvalid --tag "${options.tag}" (expected e.g. v1.4.4).`);
  }
  return options;
}

function readZipBytes(zipPath) {
  let zipBytes = null;
  try {
    zipBytes = readFileSync(zipPath);
  } catch (error) {
    throw new Error(`Could not read extension zip "${zipPath}": ${error.message}`, {
      cause: error,
    });
  }
  if (zipBytes.length === 0) {
    throw new Error(`Extension zip "${zipPath}" is empty.`);
  }
  return zipBytes;
}

export async function main({
  argv = process.argv.slice(2),
  env = process.env,
  fetchFn = globalThis.fetch,
  logger = console,
  sleep,
} = {}) {
  try {
    const options = parseArgs(argv);
    const config = getPublishingConfig(env);

    if (config.state !== "configured") {
      // Automatic releases must not fail before the one-time setup is done.
      if (!options.manual && options.mode === "publish" && config.state === "unconfigured") {
        logger.warn(
          "::warning::Chrome Web Store publishing is not configured yet, skipping. " +
            "See docs/chrome-web-store-publishing.md to enable automatic publishing.",
        );
        return 0;
      }
      throw new Error(
        "Chrome Web Store publishing is not fully configured. Missing repository " +
          `variable(s): ${config.missing.join(", ")}. See docs/chrome-web-store-publishing.md.`,
      );
    }

    const token = env.CWS_ACCESS_TOKEN?.trim();
    if (!token) {
      throw new Error(
        "CWS_ACCESS_TOKEN is empty. The Google authentication step must run before this script.",
      );
    }

    const client = {
      fetchFn,
      token,
      publisherId: config.publisherId,
      extensionId: config.extensionId,
      baseUrl: API_BASE_URL,
    };

    if (options.mode === "check") {
      const summary = summarizeStatus(await fetchStatus(client));
      logger.log("Chrome Web Store credentials work. Nothing was uploaded.");
      logger.log(
        `Published: version ${summary.publishedVersion ?? "none"} (${summary.publishedState ?? "unknown"})`,
      );
      logger.log(
        `Submitted: version ${summary.submittedVersion ?? "none"} (${summary.submittedState ?? "unknown"})`,
      );
      return 0;
    }

    const zipBytes = readZipBytes(options.zip);
    const { upload, published } = await publishPackage(client, zipBytes, { sleep });
    logger.log(
      `Uploaded to Chrome Web Store: version ${upload.crxVersion ?? "unknown"} (${upload.uploadState ?? "unknown"})`,
    );
    logger.log(
      `Submitted for review: ${published.state ?? "unknown"}` +
        (options.tag ? ` (tag ${options.tag})` : ""),
    );
    for (const warning of published.warningInfo?.warnings ?? []) {
      logger.warn(
        `Chrome Web Store warning (${warning.reason ?? "unknown"}): ${
          warning.description ?? JSON.stringify(warning)
        }`,
      );
    }
    return 0;
  } catch (error) {
    logger.error(error.message);
    return 1;
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exitCode = await main();
}
