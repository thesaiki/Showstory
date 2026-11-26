const { chromium, devices } = require("playwright");
const fs = require("fs");
const S = process.argv[2];
const WEB = "http://localhost:8081";
const codeFor = async (email) => {
  for (let i = 0; i < 40; i++) {
    const log = fs.readFileSync(`${S}/api.log`, "utf8");
    const re = new RegExp(`\\[mail\\] to=${email.replace(/[.]/g, "\\.")} subject=Your ShowingStory sign-in code\\nYour code is (\\d{6})`, "g");
    const all = [...log.matchAll(re)];
    if (all.length) return all.at(-1)[1];
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("no code for " + email);
};
async function signIn(page, email) {
  await page.goto(`${WEB}/sign-in`);
  await page.getByLabel("Email").fill(email);
  const before = fs.readFileSync(`${S}/api.log`, "utf8").length;
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.getByLabel("6-digit code").waitFor();
  for (let i = 0; i < 40 && fs.readFileSync(`${S}/api.log`, "utf8").length === before; i++) await page.waitForTimeout(250);
  await page.getByLabel("6-digit code").fill(await codeFor(email));
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByText("Stories", { exact: true }).first().waitFor();
}
const shot = (page, name) => page.screenshot({ path: `${S}/${name}.png`, fullPage: true });
(async () => {
  const browser = await chromium.launch();
  const errors = [];
  // ---------- Realtor on a laptop ----------
  const rctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 });
  const r = await rctx.newPage();
  r.on("pageerror", (e) => errors.push("realtor: " + e.message));
  await signIn(r, "realtor@showingstory.test");
  await r.getByText("Alex & Sam (test)").waitFor();
  await shot(r, "01-realtor-dashboard");
  await r.getByText("Alex & Sam (test)").click();
  await r.getByText("123 Maple Avenue").first().waitFor();
  await r.getByRole("button", { name: "Add listing" }).click();
  await r.getByLabel("Paste listing text or link").fill(`42 Willow Road, Oakville, ON L6J 2X1
MLS#: W87654321   List Price: $1,089,000
Type: Detached
Bedrooms: 3   Washrooms: 2
Taxes: $6,120.00 / 2025
Garage Type: Attached   Parking Spaces: 3
Client Remarks: Sun-filled family home. https://cdn.example.com/a.jpg`);
  await r.getByRole("button", { name: "Extract details" }).click();
  await r.waitForFunction(() => [...document.querySelectorAll("input")].some((i) => i.value === "42 Willow Road"));
  await shot(r, "02-realtor-paste-preview");
  await r.getByRole("button", { name: "Share with buyers" }).click();
  await r.waitForURL((u) => !u.pathname.endsWith("/add-listing"));
  await r.getByText("42 Willow Road").first().waitFor();
  await r.waitForTimeout(500);
  await shot(r, "03-realtor-story");

  // ---------- Buyer on a phone ----------
  const bctx = await browser.newContext({ ...devices["iPhone 13"] });
  const b = await bctx.newPage();
  b.on("pageerror", (e) => errors.push("buyer: " + e.message));
  await signIn(b, "alex@showingstory.test");
  await b.getByText("Alex & Sam (test)").click();
  await b.getByRole("button", { name: "Must-haves" }).click();
  await b.getByRole("button", { name: 'Add "3+ bedrooms"' }).click(); // must-have by default
  await b.getByRole("button", { name: "Good-to-have" }).click();
  await b.getByRole("button", { name: 'Add "Garage"' }).click();
  await b.getByLabel("Or describe it in your own words").fill("Updated kitchen");
  await b.getByRole("button", { name: "Add", exact: true }).click();
  await b.getByText("Updated kitchen").first().waitFor();
  // weights: Garage 5, kitchen 3
  const card = (label) => b.locator("div", { has: b.getByText(label, { exact: true }) }).filter({ has: b.getByRole("button", { name: "Not at all" }) }).last();
  await card("Garage").getByRole("button", { name: "5", exact: true }).click();
  await card("Updated kitchen").getByRole("button", { name: "3", exact: true }).click();
  await b.waitForTimeout(800);
  await shot(b, "04-buyer-criteria");
  await b.goBack();
  await b.getByRole("button", { name: "Capture this showing" }).first().click();
  await b.getByText("Must-haves", { exact: true }).waitFor();
  const t0 = Date.now();
  await b.getByRole("button", { name: "Yes", exact: true }).first().click();
  const niceCard = (label) => b.locator("div", { has: b.getByText(label, { exact: true }) }).filter({ has: b.getByRole("button", { name: "Best" }) }).last();
  await niceCard("Garage").getByRole("button", { name: "Best" }).click();
  await niceCard("Updated kitchen").getByRole("button", { name: "Good", exact: true }).click();
  const overall = b.locator("div", { has: b.getByLabel("One-line summary") }).filter({ has: b.getByRole("button", { name: "Better" }) }).last();
  await overall.getByRole("button", { name: "Better" }).click();
  await b.getByLabel("One-line summary").fill("Big garage, kitchen is dated");
  await shot(b, "05-buyer-capture");
  await b.getByRole("button", { name: "Done with this house" }).click();
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  await b.getByText("Showings", { exact: true }).waitFor();
  await b.waitForTimeout(1500);
  await b.getByRole("button", { name: "Ranking" }).click();
  await b.getByText("Together", { exact: false }).first().waitFor({ timeout: 10000 });
  await shot(b, "06-buyer-ranking");
  console.log(JSON.stringify({ captureSeconds: secs, errors }));
  await browser.close();
})().catch(async (e) => { console.error("FAILED", e.message); process.exit(1); });
