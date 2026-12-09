import { test, expect, screenButtons, screenOf, type Harness } from "../fixtures";

const RESET_PATH = `/reset-password?reset_url=${encodeURIComponent(
  "https://dropdeadextensions.com/account/reset/123/abc"
)}&email=${encodeURIComponent("pat@example.com")}`;

const LINK_STATES = {
  expired: { message: "This reset link has expired.", heading: { none: "Link Expired", sent: "Link Expired", recently_sent: "Link Expired" } },
  invalid: { message: "This reset link is invalid or has already been used.", heading: { none: "Invalid link", sent: "Check your email", recently_sent: "This link didn't work" } },
} as const;

// Once a fresh link is in the inbox, closing is the next step (PR #55).
// Inside the resend cooldown "Request a new link" is shown but disabled until
// the cooldown ends, so no request can be made inside it (PR #56). With no
// email sent, requesting one stays first.
const EXPECTED_BUTTONS = {
  none: ["Request a new link", "Close"],
  sent: ["Close", "Request a new link"],
  recently_sent: ["Close", "Request a new link"],
} as const;

async function submitDeadLink(
  harness: Harness,
  state: keyof typeof LINK_STATES,
  freshLink: keyof typeof EXPECTED_BUTTONS,
  extra: Record<string, unknown> = {}
) {
  harness.fake("reset-password", {
    status: 400,
    body: { success: false, statusCode: 400, freshLink, errorMessage: [LINK_STATES[state].message], ...extra },
  });
  const app = await harness.open(RESET_PATH);
  await app.locator('input[name="password"]').fill("MyNewPass123");
  await app.locator('input[name="confirmPassword"]').fill("MyNewPass123");
  await app.getByRole("button", { name: "Reset Password" }).click();
  return app;
}

for (const state of Object.keys(LINK_STATES) as (keyof typeof LINK_STATES)[]) {
  for (const freshLink of Object.keys(EXPECTED_BUTTONS) as (keyof typeof EXPECTED_BUTTONS)[]) {
    test(`${state} link, freshLink ${freshLink}: buttons`, async ({ harness }) => {
      const app = await submitDeadLink(harness, state, freshLink);
      const buttons = await screenButtons(app, LINK_STATES[state].heading[freshLink]);
      expect(buttons).toEqual(EXPECTED_BUTTONS[freshLink]);
    });
  }
}

test("Close after a fresh link was sent tells the theme to close", async ({ harness }) => {
  const app = await submitDeadLink(harness, "invalid", "sent");
  await screenOf(app, "Check your email").getByRole("button", { name: "Close", exact: true }).click();
  await expect.poll(() => harness.messageTypes()).toContain("CLOSE_IFRAME");
});

test("inside the cooldown, Request a new link is disabled until the time shown, then works", async ({ harness, page }) => {
  await page.clock.install();
  const app = await submitDeadLink(harness, "invalid", "recently_sent", { retryAfterSeconds: 300 });
  const screen = screenOf(app, "This link didn't work");
  await expect(screen.getByText(/Otherwise you can request a new link at \d{1,2}:\d{2}/)).toBeVisible();
  const request = screen.getByRole("button", { name: "Request a new link" });
  await expect(request).toBeDisabled();
  await expect(screen.getByRole("link", { name: /Need help/ })).toBeVisible();
  await page.clock.fastForward("07:00");
  await expect(request).toBeEnabled();
  await expect(screen.getByText("You can request a new link now.", { exact: true })).toBeAttached();
  await expect(screen.getByText(/Otherwise you can request a new link now\./)).toBeVisible();
  await request.click();
  await expect(app.getByRole("heading", { level: 1, name: "Reset password" })).toBeVisible();
});

test("inside the cooldown with no time from the server: enabled, says in a few minutes", async ({ harness }) => {
  const app = await submitDeadLink(harness, "invalid", "recently_sent");
  const screen = screenOf(app, "This link didn't work");
  await expect(screen.getByText(/request a new link in a few minutes\./)).toBeVisible();
  await expect(screen.getByRole("button", { name: "Request a new link" })).toBeEnabled();
});

test("rejected link with a fresh email sent: neutral copy", async ({ harness }) => {
  const app = await submitDeadLink(harness, "invalid", "sent");
  await expect(app.getByText(/This link didn't work, so we just emailed you a fresh one/)).toBeVisible();
});

test("Request a new link opens the forgot-password view", async ({ harness }) => {
  const app = await submitDeadLink(harness, "invalid", "none");
  await screenOf(app, "Invalid link").getByRole("button", { name: "Request a new link" }).click();
  await expect(app.getByRole("heading", { level: 1, name: "Reset password" })).toBeVisible();
  await expect(app.getByRole("button", { name: "Send reset link" })).toBeVisible();
});
