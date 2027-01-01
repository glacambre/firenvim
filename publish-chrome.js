const crypto = require("crypto");
const fs = require("fs");

const EXTENSION_ID = "egpjdkipkomnmjhjmdamaniclmdlobbo";
const API = "https://chromewebstore.googleapis.com";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/chromewebstore";
const POLL_INTERVAL_MS = 5000;
const MAX_POLLS = 60;

function getEnv(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Environment variable ${name} is not set.`);
  }
  return value;
}

async function request(description, url, options) {
  const response = await fetch(url, options);
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`${description} failed with status ${response.status}: ${body}`);
  }
  return JSON.parse(body);
}

// https://developers.google.com/identity/protocols/oauth2/service-account#httprest
async function getAccessToken(key) {
  const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = encode({ alg: "RS256", typ: "JWT" }) + "." + encode({
    iss: key.client_email,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
  });
  const signature = crypto.sign("RSA-SHA256", Buffer.from(unsigned), key.private_key);
  const { access_token } = await request("Authentication", TOKEN_URL, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${signature.toString("base64url")}`,
    }),
  });
  return access_token;
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args[0] === "--dry-run";
  if (dryRun) {
    args.shift();
  }
  const zipPath = args[0];
  if (args.length !== 1 || zipPath.startsWith("-")) {
    throw new Error("Usage: node publish-chrome.js [--dry-run] path/to/chrome.zip");
  }
  const zip = fs.readFileSync(zipPath);
  const item = `publishers/${getEnv("CHROME_PUBLISHER_ID")}/items/${EXTENSION_ID}`;
  const token = await getAccessToken(JSON.parse(getEnv("CHROME_SERVICE_ACCOUNT_KEY")));
  const headers = { Authorization: `Bearer ${token}` };

  if (dryRun) {
    const status = await request("Status check", `${API}/v2/${item}:fetchStatus`, { headers });
    console.log(`Credentials are valid, not uploading anything. Current status: ${JSON.stringify(status)}`);
    return;
  }

  console.log(`Uploading ${zipPath}...`);
  const upload = await request("Upload", `${API}/upload/v2/${item}:upload`, {
    method: "POST",
    headers,
    body: zip,
  });

  let state = upload.uploadState;
  for (let i = 0; /IN_PROGRESS$/.test(state) && i < MAX_POLLS; ++i) {
    await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
    const status = await request("Status check", `${API}/v2/${item}:fetchStatus`, { headers });
    state = status.lastAsyncUploadState;
  }
  if (state !== "SUCCEEDED") {
    throw new Error(`Upload did not succeed, last state: ${state}. ${JSON.stringify(upload)}`);
  }

  console.log("Submitting for review...");
  const publish = await request("Publication", `${API}/v2/${item}:publish`, {
    method: "POST",
    headers,
  });
  console.log(`Done: ${JSON.stringify(publish)}`);
}

main().catch(e => {
  console.error(e.message);
  process.exitCode = 1;
});
