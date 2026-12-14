import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/**
 * Jumps finite animations (page entrances, dialogs, toasts, the hero carousel) to their end state, so colour
 * contrast is measured on the settled page rather than mid-fade. Looping animations are left alone.
 */
async function settleAnimations(page: Page) {
  await page.evaluate(() => {
    for (const a of document.getAnimations()) {
      if (a.effect?.getTiming().iterations !== Infinity) a.finish();
    }
  });
}

/** Fails on any WCAG 2.2 A/AA violation. */
export async function expectNoA11yViolations(page: Page) {
  await settleAnimations(page);
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const summary = results.violations.map(
    (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
  expect(summary).toEqual([]);
}
