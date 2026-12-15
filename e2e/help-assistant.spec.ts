import { expect, test } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { gotoHydrated } from "./helpers";

test("help dialog is keyboard accessible and passes axe", async ({ page }) => {
  await gotoHydrated(page, "/");
  const trigger = page.getByRole("button", { name: "Help", exact: true });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Help" });
  await expect(dialog).toBeVisible();
  await expectNoA11yViolations(page);
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("help page opens the assistant from its header", async ({ page }) => {
  await gotoHydrated(page, "/help");
  await expect(page.getByRole("link", { name: /Safety center/ })).toBeVisible();
  await page.getByRole("button", { name: "Ask a question" }).click();
  await expect(page.getByRole("dialog", { name: "Help" })).toBeVisible();
});
