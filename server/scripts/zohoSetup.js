// FILE: server/scripts/zohoSetup.js
//
// One-time helper to connect Zoho Inventory. Run from /server:
//
//   node scripts/zohoSetup.js token <GRANT_CODE>   → prints your ZOHO_REFRESH_TOKEN
//   node scripts/zohoSetup.js orgs                 → lists organisations + their ids
//   node scripts/zohoSetup.js test                 → checks that everything works
//
// STEP BY STEP
//  1. https://api-console.zoho.in  (India; .com / .eu for other regions)
//     → "Add Client" → "Self Client" → Create.  Copy Client ID + Client Secret
//     into server/.env (ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_DC=in).
//  2. Self Client → "Generate Code" tab:
//       Scope : ZohoInventory.items.READ,ZohoInventory.inventoryadjustments.CREATE,ZohoInventory.settings.READ
//       Time  : 10 minutes      Description : sanwariyas
//     → Create → copy the code (valid only 10 minutes!).
//  3. node scripts/zohoSetup.js token <that code>  → put the printed
//     refresh token into .env as ZOHO_REFRESH_TOKEN.
//  4. Add  ZOHO_ENABLED=true  and run:  node scripts/zohoSetup.js orgs
//     → copy your organisation id into .env as ZOHO_ORGANIZATION_ID.
//  5. node scripts/zohoSetup.js test   → should print "Connected".
import "dotenv/config";
import { readFileSync } from "node:fs";
import {
  zohoConfig,
  zohoRequest,
  testConnection,
} from "../services/zohoService.js";

const [command, input] = process.argv.slice(2);
const arg = command === "token" && input === "-" && !process.stdin.isTTY
  ? readFileSync(0, "utf8").trim() : input;
const cfg = zohoConfig();

const exitWith = (message) => {
  console.error(message);
  process.exit(1);
};

if (command === "token") {
  if (!process.stdout.isTTY) exitWith("Token output requires a private interactive terminal.");
  if (!arg || arg === "-") exitWith("Supply a grant code through private stdin using token -.");
  if (!cfg.clientId || !cfg.clientSecret)
    exitWith("Set ZOHO_CLIENT_ID and ZOHO_CLIENT_SECRET in .env first.");
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    code: arg,
  });
  const response = await fetch(`${cfg.domains.accounts}/oauth/v2/token`, {
    method: "POST", redirect:"error", signal:AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  }).catch(() => exitWith("Token endpoint unavailable."));
  const json = await response.json().catch(() => ({}));
  if (!response.ok || typeof json?.refresh_token !== "string" || !/^[A-Za-z0-9._~-]+$/.test(json.refresh_token))
    exitWith(
      `Token exchange failed.\n(The code is valid for 10 minutes only — generate a new one. Also check ZOHO_DC.)`,
    );
  console.log("\nAdd this to server/.env:\n");
  console.log(`ZOHO_REFRESH_TOKEN=${json.refresh_token}\n`);
} else if (command === "orgs") {
  const json = await zohoRequest("GET", "/organizations", { noOrg: true });
  console.log("\nYour Zoho organisations:");
  for (const org of json.organizations || [])
    console.log(
      ` - ${org.name}  →  ZOHO_ORGANIZATION_ID=${org.organization_id}`,
    );
  console.log("");
} else if (command === "test") {
  const result = await testConnection();
  console.log(
    `\nConnected ✔  Organisation: ${result.organization} (${result.organizationId})\n`,
  );
} else {
  exitWith("Commands: token <code> | orgs | test");
}
