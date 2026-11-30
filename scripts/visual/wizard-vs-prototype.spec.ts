import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { MOCK, resetMock, seedUser, signInWithEmailCode } from "../../e2e/helpers";

// Same sample data on both sides: the mock's complete listing (e2e/mock-supabase completeListing).
const OUT = join(process.cwd(), "docs/screenshots/wizard-vs-prototype");
const WIDTHS = [1280, 390] as const;
const STEPS = ["photos", "basics", "pricing", "availability", "handoff", "review"] as const;
const SCREENS = [...STEPS.map((s, i) => ({ name: `${i + 1}-${s}`, proto: i, app: s })), { name: "7-live" }, { name: "8-bidding" }];

/** Full-height shot, so the fixed footer lands at the bottom like on a real screen. */
async function shot(page: Page, width: number): Promise<Buffer> {
  await page.setViewportSize({ width, height: 900 });
  await page.waitForTimeout(400);
  const h = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width, height: Math.max(h, 900) });
  await page.waitForTimeout(300);
  return page.screenshot();
}

async function protoScreen(page: Page, screen: (typeof SCREENS)[number]) {
  await page.goto("/ybuy-list-item-prototype.html");
  // The prototype keeps its state in script-level consts (S, SAMPLES, render), so drive it with code text.
  const mode =
    "proto" in screen
      ? `S.step = ${screen.proto};`
      : screen.name === "7-live"
        ? `S.mode = "live";`
        : `S.mode = "bid"; S.bid = true; pickQuick(0); S.bMin = bidLo();`;
  await page.evaluate(`
    Object.assign(S, {
      photos: [SAMPLES[0]], aiState: "ready", title: "Cordless drill", desc: "Cleaned after every rental.",
      cat: "Tools", value: "50", rate: "25", rateTouched: true,
      addr: "100 Dodge St, Omaha, NE 68132", addrPicked: true, hrs: new Set(["morn"]),
    });
    document.querySelector("#title").value = S.title;
    document.querySelector("#desc").value = S.desc;
    document.querySelector("#rate").value = S.rate;
    document.querySelector("#value").value = S.value;
    document.querySelector("#addr").value = S.addr;
    ${mode}
    render();
  `);
}

test("wizard vs prototype", async ({ page, request }) => {
  mkdirSync(OUT, { recursive: true });
  await resetMock(request);
  const { id: ownerId } = await seedUser(request, { email: "owner@example.com", onboarded: true });
  const seed = async (status: string) =>
    ((await (await request.post(`${MOCK}/__mock/owner-listing`, { data: { ownerId, status, payouts: false } })).json()) as { id: string }).id;
  const draft = await seed("draft");
  const live = await seed("published");
  await signInWithEmailCode(page, request, "owner@example.com", `/owner/listings/${draft}/edit?step=photos`);
  await expect(page.locator("#step-title")).toBeVisible();

  for (const screen of SCREENS) {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await protoScreen(page, screen);
      const left = await shot(page, width);

      const url =
        "app" in screen
          ? `/owner/listings/${draft}/edit?step=${screen.app}`
          : screen.name === "7-live"
            ? `/owner/listings/${live}/live`
            : `/owner/listings/${live}/bidding`;
      await page.setViewportSize({ width, height: 900 });
      await page.goto(url);
      await expect(page.locator("#step-title")).toBeVisible();
      if (screen.name === "8-bidding") await page.getByRole("group", { name: "Quick picks" }).getByRole("button").first().click();
      const right = await shot(page, width);

      // Side by side: prototype left, app right.
      const pair = await page.context().newPage();
      await pair.setViewportSize({ width: width * 2 + 48, height: 900 });
      await pair.setContent(
        `<body style="margin:0;background:#888;font:600 14px system-ui;color:#fff">` +
          `<div style="display:flex;gap:16px;padding:16px;align-items:flex-start">` +
          `<figure style="margin:0"><figcaption>Prototype</figcaption><img style="display:block;width:${width}px" src="data:image/png;base64,${left.toString("base64")}"></figure>` +
          `<figure style="margin:0"><figcaption>App</figcaption><img style="display:block;width:${width}px" src="data:image/png;base64,${right.toString("base64")}"></figure>` +
          `</div></body>`,
      );
      await pair.waitForLoadState("load");
      await pair.screenshot({ path: join(OUT, `${screen.name}-${width}.png`), fullPage: true });
      await pair.close();
    }
  }
});
