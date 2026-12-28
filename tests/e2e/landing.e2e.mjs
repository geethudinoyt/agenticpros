/**
 * End-to-end test for the separate Command Center landing website (`landing/`).
 *
 *   npm run test:e2e:landing
 *
 * Serves the static site from a tiny local HTTP server (the same static files Vercel
 * hosts) and drives it in real Chrome:
 *   - HTML / SEO / link / asset contract (33 tools, every link, image, font exists)
 *   - Hero "claimed vs audited" deck + re-run audit animation
 *   - Approval card demo (approve / deny / replay)
 *   - Tour tabs (click + keyboard), FAQ accordion, counters, tools search & categories
 *   - Copy buttons (clipboard) and the one-click "Open Command Center" CTA
 *   - Mobile layout + menu, tablet overflow, reduced-motion fallbacks
 * No external network is required: the main-app navigation is intercepted.
 */
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { chromium } from "playwright-core";

const root = resolve(import.meta.dirname, "..", "..");
const site = join(root, "landing");
const MAIN = "https://agenticpros.vercel.app/";
const APK = "https://github.com/geethudinoyt/agenticpros/releases/download/v1.0.0/CommandCenter-android-1.0.0.apk";
const GITHUB = "https://github.com/geethudinoyt/agenticpros";
const NPM = "https://www.npmjs.com/package/command-center-agent-mcp";
const TOOL_NAMES = [
  "list_projects", "create_project", "get_project", "get_progress", "submit_plan", "add_task",
  "start_task", "complete_task", "verify_task", "block_task", "reopen_task", "post_update",
  "request_permission", "wait_for_decision", "check_decision", "get_inbox", "wait_for_inbox", "reply_message", "ack_message",
  "register_session", "heartbeat_session", "report_rate_limit", "end_session", "list_sessions",
  "add_goal", "join_team", "team_status", "claim_next_task", "handoff_task",
  "submit_audit", "get_audit", "request_audit", "link_subagent",
];

function fail(message) {
  console.error(`Landing e2e failed: ${message}`);
  throw new Error(message);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".ico": "image/x-icon",
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/" || pathname === "") pathname = "/index.html";
    const filePath = resolve(site, "." + pathname);
    if (filePath !== site && !filePath.startsWith(site + sep)) {
      res.writeHead(403).end("forbidden");
      return;
    }
    const buf = await readFile(filePath);
    res.writeHead(200, { "content-type": MIME[extname(filePath).toLowerCase()] || "application/octet-stream", "cache-control": "no-store" });
    res.end(buf);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" }).end("not found");
  }
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;

// ─────────────────────────── static contract checks ───────────────────────────
const html = readFileSync(join(site, "index.html"), "utf8");
const css = readFileSync(join(site, "styles.css"), "utf8");
const js = readFileSync(join(site, "app.js"), "utf8");
const R = { static: {} };

for (const f of ["index.html", "styles.css", "app.js", "vercel.json", "robots.txt", "sitemap.xml", "favicon.svg", "favicon-32.png", "apple-touch-icon.png", "og.png", "assets/fonts/fonts.css"]) {
  if (!existsSync(join(site, f))) fail(`missing static file: landing/${f}`);
}
const vercelCfg = JSON.parse(readFileSync(join(site, "vercel.json"), "utf8"));
if (vercelCfg.outputDirectory !== "." || vercelCfg.framework !== null) fail("vercel.json should be a plain static deployment of the landing folder");
if (!JSON.stringify(vercelCfg.headers).includes("Content-Security-Policy")) fail("vercel.json is missing security headers");

// Local assets referenced from HTML/CSS exist on disk.
const localRefs = [...html.matchAll(/(?:src|href)="\.\/([^"#?]+)"/g)].map((m) => m[1]);
for (const ref of localRefs) {
  if (!existsSync(join(site, ref))) fail(`referenced local asset missing: ${ref}`);
}
const fontRefs = [...readFileSync(join(site, "assets", "fonts", "fonts.css"), "utf8").matchAll(/url\("\.\/([^"]+)"\)/g)].map((m) => m[1]);
if (fontRefs.length < 3) fail(`expected at least 3 self-hosted fonts, found ${fontRefs.length}`);
for (const f of fontRefs) if (!existsSync(join(site, "assets", "fonts", f))) fail(`font file missing: ${f}`);
// Every local asset referenced by the CSS url() exists too.
for (const m of css.matchAll(/url\("\.\/([^"]+)"\)/g)) {
  if (!existsSync(join(site, m[1]))) fail(`CSS references missing asset: ${m[1]}`);
}

// SEO + structure.
const title = /<title>([^<]+)<\/title>/.exec(html)?.[1] || "";
if (!title.includes("Command Center")) fail("title missing");
if (!/<meta name="description" content="[^"]{60,}"/.test(html)) fail("meta description missing/short");
if (!/<link rel="canonical" href="https:\/\/getcommandcenter\.vercel\.app\/"/.test(html)) fail("canonical URL missing");
if (!/<meta property="og:image" content="https:\/\/getcommandcenter\.vercel\.app\/og\.png"/.test(html)) fail("og:image missing");
if (!/application\/ld\+json/.test(html)) fail("JSON-LD missing");
if ((html.match(/<h1[\s>]/g) || []).length !== 1) fail("page must have exactly one h1");
if (!/<html lang="en">/.test(html)) fail("html lang missing");
if (/lorem ipsum|FIXME|TODO:|\[TODO\]|placeholder text/i.test(html)) fail("placeholder text left in landing page");

// Every in-page anchor resolves, every outbound link is expected + safe.
const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
for (const m of html.matchAll(/href="#([^"]+)"/g)) {
  if (!ids.has(m[1])) fail(`in-page link points to missing id #${m[1]}`);
}
const externalLinks = [...html.matchAll(/<a\b[^>]*href="(https?:\/\/[^"]+)"[^>]*>/g)];
const allowedHosts = new Set(["agenticpros.vercel.app", "github.com", "www.npmjs.com"]);
for (const m of externalLinks) {
  const tag = m[0];
  const url = m[1];
  const host = new URL(url).host;
  if (!allowedHosts.has(host)) fail(`unexpected external link: ${url}`);
  if (!/rel="noopener[^"]*"/.test(tag)) fail(`external link without rel=noopener: ${url}`);
  if (!/target="_blank"/.test(tag)) fail(`external link should open in a new tab: ${url}`);
}
const mainLinks = externalLinks.filter((m) => m[1] === MAIN).length;
if (mainLinks < 6) fail(`expected the one-click main app CTA in nav, hero, tour, install, final CTA, footer and mobile menu (found ${mainLinks})`);
if (!html.includes(APK)) fail("Android APK download link missing");
if (!html.includes(NPM)) fail("npm package link missing");
if (!html.includes(GITHUB)) fail("GitHub link missing");
// The landing site must stay separate from the dashboard app.
if (/web\/dist|\/src\/main\.tsx|id="root"/.test(html)) fail("landing page should not embed the dashboard app");
if (!html.includes('./styles.css') || !html.includes('./app.js')) fail("landing page must use its own styles.css and app.js");

// Images: every <img> has alt + width + height + a local source that exists.
const imgs = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
if (imgs.length < 8) fail(`expected product screenshots on the landing page, found ${imgs.length} images`);
for (const tag of imgs) {
  if (!/\salt="[^"]*"/.test(tag)) fail(`img without alt attribute: ${tag.slice(0, 90)}`);
  if (!/\swidth="\d+"/.test(tag) || !/\sheight="\d+"/.test(tag)) fail(`img without intrinsic size: ${tag.slice(0, 90)}`);
  const src = /src="\.\/([^"]+)"/.exec(tag)?.[1];
  if (!src || !existsSync(join(site, src))) fail(`img source missing: ${tag.slice(0, 90)}`);
}

// Tools: the landing must list the real 33 MCP tools exactly once each, in the right categories.
const toolGrid = /<div class="tools-grid" id="toolsGrid"[\s\S]*?<\/div>\s*<div class="tools-empty"/.exec(html)?.[0] || "";
const found = [...toolGrid.matchAll(/<div class="tool" data-tool data-cat="([^"]+)"><code>([^<]+)<\/code>/g)];
if (found.length !== 33) fail(`tools grid should list 33 tools, found ${found.length}`);
const foundNames = found.map((m) => m[2]).sort();
if (JSON.stringify(foundNames) !== JSON.stringify([...TOOL_NAMES].sort())) fail(`tool names mismatch: ${foundNames.filter((n) => !TOOL_NAMES.includes(n)).join(", ")}`);
const catCounts = {};
for (const m of found) catCounts[m[1]] = (catCounts[m[1]] || 0) + 1;
const expectCats = { plan: 6, flow: 6, input: 7, sessions: 5, teams: 5, audit: 4 };
for (const [cat, n] of Object.entries(expectCats)) if (catCounts[cat] !== n) fail(`category ${cat} should have ${n} tools, found ${catCounts[cat]}`);
// The category filter buttons advertise the same counts.
for (const m of html.matchAll(/<button type="button" class="tool-cat[^"]*" data-cat="([^"]+)"[^>]*>([^<]*(?:<span>(\d+)<\/span>)?)/g)) {
  const cat = m[1];
  const n = Number(m[3]);
  const expected = cat === "all" ? 33 : expectCats[cat];
  if (n !== expected) fail(`category button ${cat} shows ${n}, expected ${expected}`);
}
// app.js syntax must parse (caught early, before the browser does).
new Function(js);
R.static = { localRefs: localRefs.length, externalLinks: externalLinks.length, mainLinks, imgs: imgs.length, tools: found.length, catCounts };

// ─────────────────────────── browser flows ───────────────────────────
const browser = await chromium.launch({ channel: "chrome", headless: true });
const pageErrors = [];
const consoleErrors = [];
const failedRequests = [];

async function newPage(context) {
  const page = await context.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  page.on("requestfailed", (r) => {
    // Requests to external hosts (e.g. the stubbed main app navigation) are not part of the site's own assets.
    if (r.url().startsWith(base)) failedRequests.push(`${r.url()} ${r.failure()?.errorText || ""}`);
  });
  return page;
}

try {
  // —— Desktop ——
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  // Stub only the outbound "Open Command Center" page so the one-click CTA can be tested offline.
  await ctx.route(`${MAIN}**`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>Command Center dashboard</title><h1>stub dashboard</h1>" }));
  const page = await newPage(ctx);
  await page.goto(base + "/", { waitUntil: "load" });
  await page.waitForSelector(".deck");
  await page.waitForTimeout(1200);

  // Fonts really loaded (self-hosted woff2) and there is no horizontal overflow.
  const fonts = await page.evaluate(() => ({
    sans: document.fonts.check('600 24px "Instrument Sans"'),
    serif: document.fonts.check('italic 400 24px "Instrument Serif"'),
    mono: document.fonts.check('500 12px "JetBrains Mono"'),
    loaded: [...document.fonts].filter((f) => f.status === "loaded").length,
  }));
  if (!fonts.sans || !fonts.serif || !fonts.mono || fonts.loaded < 3) fail(`fonts not loaded: ${JSON.stringify(fonts)}`);
  const overflowDesktop = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (overflowDesktop > 0) fail(`desktop horizontal overflow: ${overflowDesktop}px`);

  // Hero deck: initial honest audit state.
  const readDeck = () =>
    page.evaluate(() => {
      const deck = document.querySelector("#heroDeck");
      return {
        view: deck.dataset.view,
        score: document.querySelector("#deckScore").textContent.trim(),
        badge: document.querySelector("#deckBadge").textContent.trim(),
        done: document.querySelector("#deckDone").textContent.trim(),
        doneLabel: document.querySelector("#deckDoneLabel").textContent.trim(),
        over: document.querySelector("#deckOver").textContent.trim(),
        overLabel: document.querySelector("#deckOverStat span").textContent.trim(),
        delta: document.querySelector("#deckDelta").textContent.replace(/\s+/g, " ").trim(),
        claimedPct: document.querySelector("#deckClaimedPct").textContent.trim(),
        auditedPct: document.querySelector("#deckAuditedPct").textContent.trim(),
        caption: document.querySelector("#deckCaption").textContent.trim(),
        footnote: document.querySelector("#deckFootnote").textContent.trim(),
        runLabel: document.querySelector("#deckRunLabel").textContent.trim(),
        runDisabled: document.querySelector("#deckRun").disabled,
        togglesDisabled: [...document.querySelectorAll("[data-view-btn]")].some((b) => b.disabled),
        tasks: [...document.querySelectorAll("#deckTasks li")].map((li) => ({
          name: li.querySelector(".t-name").textContent.trim(),
          verdict: li.querySelector(".t-verdict").textContent.trim(),
          pct: li.querySelector(".t-pct").textContent.trim(),
          tone: li.dataset.tone,
          bar: li.querySelector(".t-bar i").style.getPropertyValue("--v").trim(),
        })),
        pressed: [...document.querySelectorAll("[data-view-btn]")].map((b) => b.getAttribute("aria-pressed")),
      };
    });
  const audited = await readDeck();
  if (audited.view !== "audited" || audited.score !== "58.8" || audited.badge !== "Fresh" || audited.tasks.length !== 4) fail(`unexpected initial deck: ${JSON.stringify(audited)}`);
  if (audited.tasks[0].verdict !== "Verified" || audited.tasks[0].pct !== "100%" || audited.tasks[1].verdict !== "Partial" || audited.tasks[1].pct !== "55%" || audited.tasks[3].verdict !== "Not done" || audited.tasks[3].pct !== "0%") {
    fail(`initial task rows wrong: ${JSON.stringify(audited.tasks)}`);
  }
  if (audited.over !== "3" || audited.overLabel !== "over-claimed" || audited.done !== "1") fail(`initial counts wrong: ${JSON.stringify(audited)}`);
  if (!audited.delta.includes("−41.2 pts vs claimed 100%")) fail(`delta text wrong: ${audited.delta}`);
  if (JSON.stringify(audited.pressed) !== JSON.stringify(["true", "false"])) fail(`aria-pressed wrong: ${audited.pressed}`);

  // Switch to the claimed view.
  await page.locator('[data-view-btn="claimed"]').click();
  await page.waitForTimeout(150);
  const claimed = await readDeck();
  if (claimed.view !== "claimed" || claimed.score !== "100" || claimed.badge !== "Unverified") fail(`claimed view wrong: ${JSON.stringify(claimed)}`);
  if (!claimed.tasks.every((t) => t.verdict === "Done" && t.pct === "100%" && t.bar === "100%")) fail(`claimed tasks wrong: ${JSON.stringify(claimed.tasks)}`);
  if (claimed.auditedPct !== "—" || claimed.over !== "—" || claimed.overLabel !== "not yet audited" || claimed.done !== "4") fail(`claimed stats wrong: ${JSON.stringify(claimed)}`);
  if (!claimed.caption.toLowerCase().includes("self-reported")) fail(`claimed caption wrong: ${claimed.caption}`);
  if (JSON.stringify(claimed.pressed) !== JSON.stringify(["false", "true"])) fail(`aria-pressed wrong after toggle: ${claimed.pressed}`);

  // Re-run audit: scanning state → back to honest numbers.
  await page.locator("#deckRun").click();
  await page.waitForTimeout(200);
  const scanning = await readDeck();
  if (scanning.badge !== "Auditing" || !scanning.runDisabled || !scanning.togglesDisabled) fail(`audit scanning state wrong: ${JSON.stringify(scanning)}`);
  if (!/Reading repository files|Running the test suite|Checking every acceptance|Recomputing honest/.test(scanning.caption)) fail(`audit scanning caption wrong: ${scanning.caption}`);
  // Toggles are ignored while scanning.
  await page.locator('[data-view-btn="audited"]').click({ force: true }).catch(() => {});
  await page.waitForFunction(() => document.querySelector("#heroDeck")?.dataset.view === "audited" && !document.querySelector("#deckRun")?.disabled, null, { timeout: 8000 });
  const afterScan = await readDeck();
  if (afterScan.score !== "58.8" || afterScan.badge !== "Fresh" || afterScan.runLabel !== "Re-run audit" || afterScan.togglesDisabled || afterScan.runDisabled) {
    fail(`post-audit state wrong: ${JSON.stringify(afterScan)}`);
  }
  if (afterScan.tasks[1].verdict !== "Partial" || afterScan.tasks[1].pct !== "55%") fail("tasks did not return to the audited values");

  // Approval card demo.
  const readApproval = () =>
    page.evaluate(() => {
      const c = document.querySelector("#approvalCard");
      return {
        state: c.dataset.state,
        actionsHidden: document.querySelector(".appr-actions").hidden,
        doneHidden: document.querySelector(".appr-done").hidden,
        result: document.querySelector("#approvalResult").textContent.trim(),
        toast: document.querySelector("#approvalToast").textContent.trim(),
        tick: document.querySelector(".appr-tick").textContent.trim(),
      };
    });
  await page.locator('[data-approval="approve"]').click();
  const approved = await readApproval();
  if (approved.state !== "approved" || !approved.actionsHidden || approved.doneHidden || approved.tick !== "✓" || !approved.result.includes("resumed instantly") || !approved.toast.includes("agent continued")) {
    fail(`approval approve flow wrong: ${JSON.stringify(approved)}`);
  }
  await page.locator("#approvalReset").click();
  const reset = await readApproval();
  if (reset.state !== "pending" || reset.actionsHidden || !reset.doneHidden || reset.toast !== "") fail(`approval replay wrong: ${JSON.stringify(reset)}`);
  await page.locator('[data-approval="deny"]').click();
  const denied = await readApproval();
  if (denied.state !== "denied" || denied.tick !== "✕" || !denied.result.includes("Denied") || !denied.toast.includes("Denial sent")) fail(`approval deny flow wrong: ${JSON.stringify(denied)}`);
  await page.locator("#approvalReset").click();

  // Copy button (hero terminal) writes to the clipboard and announces it.
  const copyBtn = page.locator(".hero-ctas [data-copy]");
  await copyBtn.click();
  await page.waitForTimeout(200);
  const copyState = await page.evaluate(async () => ({
    text: await navigator.clipboard.readText(),
    copiedClass: document.querySelector(".hero-ctas [data-copy]").classList.contains("is-copied"),
    label: document.querySelector(".hero-ctas .term-cmd").textContent.trim(),
    live: document.querySelector("#liveRegion").textContent.trim(),
  }));
  if (copyState.text !== "npm i -g command-center-agent-mcp" || !copyState.copiedClass || !copyState.label.includes("Copied") || !copyState.live.includes("npm i -g command-center-agent-mcp")) {
    fail(`hero copy button wrong: ${JSON.stringify(copyState)}`);
  }
  await page.waitForFunction(() => document.querySelector(".hero-ctas .term-cmd")?.textContent === "npm i -g command-center-agent-mcp", null, { timeout: 5000 });

  // Stats count-up finishes on the real numbers when scrolled into view.
  await page.locator(".stats").scrollIntoViewIfNeeded();
  await page.waitForFunction(() => [...document.querySelectorAll(".stat b")].map((b) => b.textContent.trim()).join(",") === "33,83,6,0", null, { timeout: 6000 });
  const statTexts = await page.locator(".stats").innerText();

  // One-click buttons to the main app: real href, popup opens the main page.
  const ctaHrefs = await page.evaluate(() =>
    [...document.querySelectorAll('a[href="https://agenticpros.vercel.app/"]')].map((a) => ({ text: a.textContent.replace(/\s+/g, " ").trim(), target: a.target, rel: a.rel, visible: !!(a.offsetWidth || a.offsetHeight) })),
  );
  if (ctaHrefs.length < 6) fail(`expected 6 visible main-app CTAs, found ${ctaHrefs.length}`);
  if (!ctaHrefs.every((c) => c.target === "_blank" && c.rel.includes("noopener"))) fail(`main CTA attributes wrong: ${JSON.stringify(ctaHrefs)}`);
  const [popup] = await Promise.all([ctx.waitForEvent("page"), page.locator("#heroOpenBtn").click()]);
  await popup.waitForLoadState("domcontentloaded");
  if (popup.url() !== MAIN) fail(`one-click CTA opened ${popup.url()} instead of ${MAIN}`);
  const popupTitle = await popup.title();
  await popup.close();
  if (!popupTitle.includes("Command Center dashboard")) fail(`unexpected popup title: ${popupTitle}`);

  // Tour tabs: click + keyboard.
  const readTour = () =>
    page.evaluate(() => ({
      selected: [...document.querySelectorAll('[role="tab"][data-tour]')].map((t) => t.getAttribute("aria-selected")),
      tabindex: [...document.querySelectorAll('[role="tab"][data-tour]')].map((t) => t.getAttribute("tabindex")),
      labelledby: document.querySelector("#tourPanel").getAttribute("aria-labelledby"),
      url: document.querySelector("#tourUrl").textContent.trim(),
      caption: document.querySelector("#tourCaption").textContent.trim(),
      active: [...document.querySelectorAll(".tour-img.is-active")].map((i) => i.getAttribute("data-tour-img")),
    }));
  const tour0 = await readTour();
  if (tour0.active.join() !== "overview" || tour0.labelledby !== "tab-overview") fail(`initial tour state wrong: ${JSON.stringify(tour0)}`);
  await page.locator("#tab-audit").click();
  const tour1 = await readTour();
  if (tour1.active.join() !== "audit" || tour1.selected.join() !== "false,true,false,false,false,false" || tour1.labelledby !== "tab-audit" || !tour1.url.includes("Honest AI audit") || !tour1.caption.includes("41.5%")) {
    fail(`tour click wrong: ${JSON.stringify(tour1)}`);
  }
  await page.locator("#tab-audit").focus();
  await page.keyboard.press("ArrowDown");
  const tour2 = await readTour();
  if (tour2.active.join() !== "team" || tour2.labelledby !== "tab-team") fail(`tour keyboard ArrowDown wrong: ${JSON.stringify(tour2)}`);
  await page.keyboard.press("End");
  const tour3 = await readTour();
  if (tour3.active.join() !== "connect" || tour3.selected[5] !== "true") fail(`tour keyboard End wrong: ${JSON.stringify(tour3)}`);
  await page.keyboard.press("Home");
  const tour4 = await readTour();
  if (tour4.active.join() !== "overview") fail(`tour keyboard Home wrong: ${JSON.stringify(tour4)}`);

  // Tools explorer.
  const readTools = () =>
    page.evaluate(() => ({
      count: document.querySelector("#toolsCount").textContent.trim(),
      visible: [...document.querySelectorAll("[data-tool]")].filter((t) => !t.hidden).map((t) => t.querySelector("code").textContent.trim()),
      emptyHidden: document.querySelector("#toolsEmpty").hidden,
      activeCat: [...document.querySelectorAll(".tool-cat.is-active")].map((b) => b.dataset.cat),
      pressed: [...document.querySelectorAll(".tool-cat")].map((b) => b.getAttribute("aria-pressed")),
    }));
  const tools0 = await readTools();
  if (tools0.visible.length !== 33 || tools0.count !== "Showing 33 of 33 tools" || !tools0.emptyHidden) fail(`initial tools state wrong: ${JSON.stringify(tools0.count)}`);
  await page.locator('.tool-cat[data-cat="teams"]').click();
  const tools1 = await readTools();
  if (tools1.visible.length !== 5 || !tools1.visible.includes("claim_next_task") || tools1.activeCat.join() !== "teams" || tools1.count !== "Showing 5 of 33 tools") fail(`tools category filter wrong: ${JSON.stringify(tools1)}`);
  await page.locator('.tool-cat[data-cat="all"]').click();
  await page.locator("#toolSearch").fill("audit");
  const tools2 = await readTools();
  if (tools2.visible.length < 4 || !tools2.visible.includes("submit_audit") || !tools2.visible.includes("get_audit") || !tools2.visible.includes("request_audit") || tools2.count !== `Showing ${tools2.visible.length} of 33 tools matching "audit"`) {
    fail(`tools search wrong: ${JSON.stringify(tools2)}`);
  }
  // Combine category + search to hit the empty state.
  await page.locator("#toolSearch").fill("claim");
  const tools3 = await readTools();
  if (!tools3.visible.includes("claim_next_task")) fail(`search for claim should include claim_next_task: ${JSON.stringify(tools3.visible)}`);
  await page.locator('.tool-cat[data-cat="audit"]').click();
  await page.locator("#toolSearch").fill("stripe"); // no audit tool mentions Stripe → empty state
  const tools4 = await readTools();
  if (tools4.visible.length !== 0 || tools4.emptyHidden) fail(`empty tools state wrong: ${JSON.stringify(tools4)}`);
  const emptyText = (await page.locator("#toolsEmpty").innerText()).replace(/\s+/g, " ");
  if (!emptyText.includes("stripe")) fail(`empty state should echo the query: ${emptyText}`);
  await page.locator("#toolsClear").click();
  const tools5 = await readTools();
  if (tools5.visible.length !== 33 || !tools5.emptyHidden || (await page.locator("#toolSearch").inputValue()) !== "" || tools5.activeCat.join() !== "all") fail(`tools clear wrong: ${JSON.stringify(tools5.count)}`);
  // "/" focuses the search box when the tools section is in view; Escape clears.
  await page.locator("#toolsGrid").scrollIntoViewIfNeeded();
  await page.waitForTimeout(250);
  await page.keyboard.press("/");
  const focused = await page.evaluate(() => document.activeElement?.id);
  if (focused !== "toolSearch") fail(`"/" should focus the tools search, focused: ${focused}`);
  await page.keyboard.type("goal");
  const tools6 = await readTools();
  if (!tools6.visible.includes("add_goal") || tools6.visible.length !== 4) fail(`search for goal wrong: ${JSON.stringify(tools6.visible)}`);
  await page.keyboard.press("Escape");
  const tools7 = await readTools();
  if (tools7.visible.length !== 33 || (await page.locator("#toolSearch").inputValue()) !== "") fail(`Escape should clear tool search: ${JSON.stringify(tools7.count)}`);

  // FAQ accordion: exclusive.
  const faqOpen = () => page.evaluate(() => [...document.querySelectorAll(".faq-list details")].map((d) => d.open));
  const faq0 = await faqOpen();
  if (faq0[0] !== true || faq0.filter(Boolean).length !== 1) fail(`initial FAQ state wrong: ${JSON.stringify(faq0)}`);
  await page.locator(".faq-list details summary").nth(1).click();
  await page.waitForTimeout(150);
  const faq1 = await faqOpen();
  if (faq1[0] !== false || faq1[1] !== true || faq1.filter(Boolean).length !== 1) fail(`FAQ should open one at a time: ${JSON.stringify(faq1)}`);

  // Every lazy image still loads when the whole page is scrolled through.
  const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y <= pageHeight; y += 700) {
    await page.evaluate((yy) => window.scrollTo(0, yy), y);
    await page.waitForTimeout(70);
  }
  await page.waitForTimeout(900);
  const brokenImgs = await page.evaluate(() => [...document.images].filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.getAttribute("src")));
  if (brokenImgs.length) fail(`broken images: ${JSON.stringify(brokenImgs)}`);
  const imgCount = await page.evaluate(() => document.images.length);

  // Nav scroll-spy + sticky header state at the bottom of the page.
  await page.evaluate(() => document.querySelector("#tools").scrollIntoView());
  await page.waitForTimeout(450);
  const navState = await page.evaluate(() => ({
    scrolled: document.querySelector("#siteHeader").classList.contains("is-scrolled"),
    active: [...document.querySelectorAll("[data-nav].is-active")].map((a) => a.getAttribute("href")),
  }));
  if (!navState.scrolled || navState.active.join() !== "#tools") fail(`scroll spy wrong: ${JSON.stringify(navState)}`);

  // No-JS resilience: content is hidden only when JS is active (`html.js`).
  const noJsEl = await page.evaluate(() => document.documentElement.classList.contains("js"));
  if (!noJsEl) fail("html.js class missing");

  R.desktop = {
    fonts,
    audited: { score: audited.score, delta: audited.delta, over: audited.over, done: audited.done },
    claimed: { score: claimed.score, over: claimed.over, overLabel: claimed.overLabel },
    auditRun: { scanningCaption: scanning.caption, finalScore: afterScan.score, badge: afterScan.badge },
    approval: { approved: approved.result, denied: denied.result, replay: reset.state },
    copy: { clipboard: copyState.text, label: copyState.label },
    stats: statTexts.replace(/\s+/g, " ").slice(0, 80),
    mainCtas: ctaHrefs.length,
    popupUrl: popup.url(),
    tourTabs: 6,
    tools: { total: tools0.visible.length, teams: tools1.visible.length, auditSearch: tools2.visible.length, emptyState: true, clear: tools5.visible.length, goalSearch: tools6.visible.length },
    faq: "exclusive",
    imagesLoaded: imgCount,
    navState,
  };
  await ctx.close();

  // —— Tablet: no overflow, menu works ——
  const tctx = await browser.newContext({ viewport: { width: 820, height: 1080 }, deviceScaleFactor: 1 });
  const tp = await newPage(tctx);
  await tp.goto(base + "/", { waitUntil: "load" });
  await tp.waitForTimeout(700);
  const tabletOverflow = await tp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (tabletOverflow > 0) fail(`tablet horizontal overflow: ${tabletOverflow}px`);
  if (!(await tp.locator("#menuBtn").isVisible())) fail("tablet menu button should be visible");
  await tp.locator("#menuBtn").click();
  if ((await tp.locator("#mobileMenu").isHidden()) || (await tp.locator("#menuBtn").getAttribute("aria-expanded")) !== "true") fail("tablet menu did not open");
  await tp.keyboard.press("Escape");
  if (!(await tp.locator("#mobileMenu").isHidden())) fail("Escape should close the mobile menu");
  const tablet = { overflow: tabletOverflow, menu: true };
  await tctx.close();

  // —— Mobile (390x844, touch) ——
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const mp = await newPage(mctx);
  await mp.goto(base + "/", { waitUntil: "load" });
  await mp.waitForTimeout(1100);
  const mob = await mp.evaluate(() => {
    const menu = document.querySelector("#menuBtn").getBoundingClientRect();
    const brand = document.querySelector(".site-header .brand").getBoundingClientRect();
    const pill = document.querySelector(".hero-pill").getBoundingClientRect();
    const cta = document.querySelector(".nav-cta");
    const h1 = document.querySelector("h1").getBoundingClientRect();
    return {
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      menuRight: menu.right,
      menuLeft: menu.left,
      brandRight: brand.right,
      brandFits: brand.left >= 0,
      pillW: pill.width,
      headerCtaHidden: getComputedStyle(cta).display === "none",
      h1Size: parseFloat(getComputedStyle(document.querySelector("h1")).fontSize),
      h1Left: h1.left,
      h1Right: h1.right,
      vw: window.innerWidth,
    };
  });
  if (mob.overflow > 0) fail(`mobile horizontal overflow: ${mob.overflow}px`);
  if (mob.menuRight > mob.vw + 0.5 || mob.menuLeft < 0) fail(`mobile menu button outside viewport: ${JSON.stringify(mob)}`);
  if (!mob.brandFits || mob.brandRight > mob.menuLeft) fail(`mobile header brand overlaps the menu button: ${JSON.stringify(mob)}`);
  if (!mob.headerCtaHidden) fail("mobile header CTA should live in the menu, not crowd the header");
  if (mob.pillW > mob.vw - 20) fail(`mobile hero pill too wide: ${mob.pillW}`);
  if (mob.h1Left < 0 || mob.h1Right > mob.vw + 0.5) fail(`mobile h1 overflows: ${JSON.stringify(mob)}`);
  // Menu opens, contains the main CTA, navigates and closes.
  await mp.locator("#menuBtn").click();
  await mp.waitForSelector("#mobileMenu:not([hidden])");
  const menuInfo = await mp.evaluate(() => ({
    links: [...document.querySelectorAll("#mobileMenu nav a")].map((a) => a.getAttribute("href")),
    mainCta: document.querySelector("#mobileMenu a.btn-primary")?.getAttribute("href"),
    expanded: document.querySelector("#menuBtn").getAttribute("aria-expanded"),
    locked: document.body.classList.contains("is-locked"),
  }));
  if (menuInfo.links.length < 7 || menuInfo.mainCta !== MAIN || menuInfo.expanded !== "true" || !menuInfo.locked) fail(`mobile menu content wrong: ${JSON.stringify(menuInfo)}`);
  await mp.locator('#mobileMenu a[href="#audit"]').click();
  await mp.waitForTimeout(700);
  const afterNav = await mp.evaluate(() => ({
    hidden: document.querySelector("#mobileMenu").hidden,
    expanded: document.querySelector("#menuBtn").getAttribute("aria-expanded"),
    locked: document.body.classList.contains("is-locked"),
    auditTop: document.querySelector("#audit").getBoundingClientRect().top,
  }));
  if (!afterNav.hidden || afterNav.expanded !== "false" || afterNav.locked) fail(`mobile menu did not close on navigation: ${JSON.stringify(afterNav)}`);
  // Deck and approval card are usable on mobile (tappable, in viewport).
  await mp.locator("#heroDeck").scrollIntoViewIfNeeded();
  await mp.waitForTimeout(350);
  await mp.locator('[data-view-btn="claimed"]').tap();
  if ((await mp.locator("#heroDeck").getAttribute("data-view")) !== "claimed") fail("mobile deck toggle failed");
  await mp.locator('[data-view-btn="audited"]').tap();
  await mp.locator('[data-approval="approve"]').scrollIntoViewIfNeeded();
  await mp.locator('[data-approval="approve"]').tap();
  if ((await mp.locator("#approvalCard").getAttribute("data-state")) !== "approved") fail("mobile approval tap failed");
  // Mobile layout for bento cards: single column and no inner overflow.
  const mobOverflowEls = await mp.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll("section, .bcard, .istep, .tool, .tour-stage, .spec, .arch, .faq-list, .footer-grid, .stats")) {
      const r = el.getBoundingClientRect();
      if (r.right > window.innerWidth + 1.5 || r.left < -1.5) out.push(`${el.className || el.id}: ${Math.round(r.left)}..${Math.round(r.right)}`);
    }
    return out;
  });
  if (mobOverflowEls.length) fail(`mobile elements overflow the viewport: ${JSON.stringify(mobOverflowEls.slice(0, 6))}`);
  // Mobile tools: search is usable and filtering works with touch.
  await mp.locator("#tools").scrollIntoViewIfNeeded();
  await mp.locator("#toolSearch").fill("subagent");
  const mobTools = await mp.evaluate(() => [...document.querySelectorAll("[data-tool]")].filter((t) => !t.hidden).map((t) => t.querySelector("code").textContent.trim()));
  if (mobTools.join() !== "link_subagent") fail(`mobile tool search wrong: ${mobTools}`);
  await mp.locator("#toolSearch").fill("");
  const mobile = { overflow: mob.overflow, menuLinks: menuInfo.links.length, menuNav: true, deckToggle: true, approvalTap: true, toolSearch: mobTools.join(), h1Size: mob.h1Size };
  await mctx.close();

  // —— Reduced motion: everything visible, audit completes quickly, no marquee animation ——
  const rctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  const rp = await newPage(rctx);
  await rp.goto(base + "/", { waitUntil: "load" });
  await rp.waitForTimeout(500);
  const reduced = await rp.evaluate(() => {
    const hiddenReveals = [...document.querySelectorAll("[data-reveal]")].filter((el) => getComputedStyle(el).opacity !== "1").length;
    const mq = document.querySelector(".marquee-track");
    const anim = getComputedStyle(mq).animationName;
    return { hiddenReveals, marqueeAnim: anim, pushAnim: getComputedStyle(document.querySelector(".push-toast")).animationName };
  });
  if (reduced.hiddenReveals !== 0) fail(`reduced motion should show all content: ${JSON.stringify(reduced)}`);
  if (reduced.marqueeAnim !== "none") fail(`marquee should not animate under reduced motion: ${JSON.stringify(reduced)}`);
  const t0 = Date.now();
  await rp.locator("#deckRun").click();
  await rp.waitForFunction(() => document.querySelector("#heroDeck")?.dataset.view === "audited" && !document.querySelector("#deckRun")?.disabled, null, { timeout: 4000 });
  const reducedAuditMs = Date.now() - t0;
  if (reducedAuditMs > 2500) fail(`reduced-motion audit took too long: ${reducedAuditMs}ms`);
  await rctx.close();

  // —— Keyboard: skip link becomes visible when focused and jumps to main content ——
  const kctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const kp = await newPage(kctx);
  await kp.goto(base + "/", { waitUntil: "load" });
  await kp.waitForTimeout(500);
  await kp.keyboard.press("Tab");
  await kp.waitForTimeout(350);
  const skip = await kp.evaluate(() => {
    const a = document.querySelector(".skip-link");
    const r = a.getBoundingClientRect();
    return { focused: document.activeElement === a, top: r.top, bottom: r.bottom, href: a.getAttribute("href") };
  });
  if (!skip.focused || skip.top < 0 || skip.bottom > 900 || skip.href !== "#main") fail(`skip link not usable: ${JSON.stringify(skip)}`);
  await kp.keyboard.press("Enter");
  await kp.waitForTimeout(300);
  const mainFocus = await kp.evaluate(() => location.hash);
  if (mainFocus !== "#main") fail(`skip link did not jump to #main: ${mainFocus}`);
  await kctx.close();

  R.mobile = mobile;
  R.tablet = tablet;
  R.reducedMotion = { ...reduced, auditMs: reducedAuditMs };
  R.keyboard = { skipLink: true };

  if (pageErrors.length) fail(`page errors: ${JSON.stringify(pageErrors)}`);
  if (consoleErrors.length) fail(`console errors: ${JSON.stringify(consoleErrors)}`);
  if (failedRequests.length) fail(`failed local requests: ${JSON.stringify(failedRequests)}`);

  console.log(JSON.stringify({ ok: true, R, pageErrors, consoleErrors }, null, 2));
} finally {
  await browser.close().catch(() => {});
  server.close();
}
