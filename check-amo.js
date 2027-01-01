const URL = "https://addons.mozilla.org/api/v5/addons/addon/firenvim@lacamb.re/versions/?filter=all_with_unlisted&page_size=1";

async function main() {
  const { WEB_EXT_API_KEY, WEB_EXT_API_SECRET } = process.env;
  if (!WEB_EXT_API_KEY || !WEB_EXT_API_SECRET) {
    throw new Error("WEB_EXT_API_KEY and WEB_EXT_API_SECRET must be set.");
  }
  const { JwtApiAuth } = await import("web-ext/util/submit-addon");
  const auth = new JwtApiAuth({ apiKey: WEB_EXT_API_KEY, apiSecret: WEB_EXT_API_SECRET });
  const response = await fetch(URL, { headers: { Authorization: await auth.getAuthHeader() } });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`Credentials check failed with status ${response.status}: ${body}`);
  }
  console.log(`Credentials are valid, latest version is ${JSON.parse(body).results[0].version}.`);
}

main().catch(e => {
  console.error(e.message);
  process.exitCode = 1;
});
