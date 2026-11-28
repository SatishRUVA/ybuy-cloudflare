import { expect, test } from "@playwright/test";
import { MOCK, resetMock, seedUser, signInWithEmailCode, waitForHeader } from "./helpers";

// The mock now serves an idle Realtime socket. This spec kills it to prove client navigation
// still commits while Realtime is unreachable and retrying.

test("navigation works with Realtime down", async ({ page, request }) => {
  await resetMock(request);
  const { id } = await seedUser(request, { email: "rt@example.com", onboarded: true });
  await request.post(`${MOCK}/__mock/dashboard`, { data: { userId: id } });
  await page.routeWebSocket(/realtime/, (ws) => void ws.close());
  await signInWithEmailCode(page, request, "rt@example.com", "/owner");
  await waitForHeader(page);
  await page.getByRole("link", { name: /earnings/i }).first().click();
  await expect(page).toHaveURL(/\/owner\/earnings/);
});
