import { expect, test, type Page } from "@playwright/test";

const AUTH_URL = "http://localhost:3001";
const ADMIN = { email: "admin@test.local", password: "AdminPass123!" };

async function setDemoMode(
  page: Page,
  enabled: boolean,
): Promise<void> {
  const action = enabled ? "Back to demo" : "Switch to production";
  await page.locator(".group").filter({ hasText: "test-app" }).first().locator("button").first().click();
  await page.getByRole("button", { name: action, exact: true }).click();
  await expect(
    page.getByText(
      enabled
        ? "Switch this application back to demo mode? The DEMO MODE warning is shown again."
        : "Switch this application to production? The DEMO MODE warning is removed from its sign-in pages and e-mails.",
      { exact: true },
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: action, exact: true }).click();
  await expect(
    page
      .locator(".group")
      .filter({ hasText: "test-app" })
      .first()
      .getByText(enabled ? "Demo" : "Production", { exact: true }),
  ).toBeVisible();
}

test("demo-mode changes use an in-app confirmation dialog", async ({ page }) => {
  await page.goto(`${AUTH_URL}/login`);
  await page.getByPlaceholder("admin@example.com").fill(ADMIN.email);
  await page.getByPlaceholder("••••••••").fill(ADMIN.password);
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(`${AUTH_URL}/profile`);
  await page.goto(`${AUTH_URL}/applications`);

  const appCard = page.locator(".group").filter({ hasText: "test-app" }).first();
  await expect(appCard.getByText("Demo", { exact: true })).toBeVisible();

  await appCard.locator("button").first().click();
  await page.getByRole("button", { name: "Switch to production", exact: true }).click();
  await expect(
    page.getByText(
      "Switch this application to production? The DEMO MODE warning is removed from its sign-in pages and e-mails.",
      { exact: true },
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(appCard.getByText("Demo", { exact: true })).toBeVisible();

  await setDemoMode(page, false);
  await setDemoMode(page, true);
});
