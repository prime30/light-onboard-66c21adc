# Problem–Solution Log

> Documented bugs and their root causes. Read this before debugging recurring issues.

---

## PSL-001: Competing Skeletons (Double Loading UI)

**Symptom**: Two overlapping loading skeletons visible during route transitions - one from `index.html` boot shell, one from React.

**Root Cause**: `AuthBootFallback` was rendering a full-page skeleton (including its own dark left panel and `100vh` wrapper) but was used as a `<Suspense>` fallback *inside* `RegistrationLayout`, which already renders the real `LeftPanel`. Result: two left panels stacking.

**Fix**: `AuthBootFallback` now renders **only the right-panel content skeleton** (form blocks + footer). A separate `GenericBootFallback` exists for non-layout routes. The boot shell in `index.html` is CSS-only and replaced on React mount.

**Key Rule**: Any Suspense fallback used inside `RegistrationLayout` must NOT include a left panel or full-page wrapper - the layout already provides those.

**Files**: `AuthBootFallback.tsx`, `index.html`, `App.tsx`

---

## PSL-002: Brown/Warm-Toned Skeleton Colors

**Symptom**: Loading skeletons had a noticeable warm brown tint instead of neutral gray.

**Root Cause**: Hardcoded HSL values with warm undertones in multiple places:
- `index.html`: `hsl(36 33% 96%)` backgrounds, `hsl(24 18% 12%)` dark panel
- `AuthBootFallback.tsx`: `hsla(28, 18%, 84%, 0.55)` shimmer gradients

**Fix**: Replaced all warm HSL values with neutral equivalents:
- Backgrounds: `hsl(0 0% 98%)` 
- Dark panel: `hsl(0 0% 12/16/20%)`
- React fallback: uses CSS variables `hsl(var(--muted))` and `hsl(var(--background))`

**Key Rule**: Never hardcode color values in skeleton/loading components. Always use CSS variable tokens from the design system.

**Files**: `index.html`, `AuthBootFallback.tsx`

---

## PSL-003: Left Panel Carousel FOUC / Jank

**Symptom**: Carousel transitions in the left panel showed a flash of unstyled/empty content when changing slides.

**Root Cause (architectural)**: Three compounding issues:
1. **Mount/unmount architecture**: Only the active slide's `<img>` existed in the DOM. On slide change, a new layer was mounted with a CSS `translateX` slide-in animation. The browser had to fetch, decode, and composite a new image during the 600ms transition.
2. **SVG noise filter**: Each slide layer included an inline SVG `feTurbulence` noise texture overlay - expensive to rasterize on every mount.
3. **Text opacity-0 entrance animations**: Carousel text content used `opacity-0 animate-fade-in` with staggered delays, starting invisible then fading in - creating a flash where text was invisible for 100-400ms.

**Fix (architecture change)**:
- **Pre-mounted crossfade**: All three slide `<img>` elements are permanently in the DOM. Active slide gets `opacity-100`, inactive get `opacity-0` via `transition-opacity duration-500`. No mounting/unmounting.
- **Removed SVG noise**: Replaced `feTurbulence` filter with a lightweight CSS radial-gradient texture overlay.
- **Removed text entrance animations**: Text content renders immediately - the background crossfade provides sufficient visual transition.

**Key Rule**: Carousels must pre-mount all slide images and transition via opacity/transform - never mount/unmount slide layers. Avoid SVG filters in animated contexts.

**Files**: `LeftPanel.tsx`, `src/index.css`

---

## PSL-004: FadeText Ref Warning

**Symptom**: React console warning: "Function components cannot be given refs."

**Root Cause**: `FadeText` was a plain function component used in contexts where React tried to attach a ref (e.g., inside animation wrappers).

**Fix**: Wrapped `FadeText` with `React.forwardRef` and added `displayName`.

**Files**: `FadeText.tsx`

---

## PSL-005: Iframe PostMessage Security

**Symptom**: Need to communicate modal state (close, auth success, etc.) to Shopify parent.

**Architecture**: 
- `use-iframe-comm.ts` handles all postMessage communication
- `allowed-origins.ts` whitelist controls which parent origins are accepted
- Message types: `CLOSE_MODAL`, `AUTH_SUCCESS`, `PASSWORD_RESET_SUCCESS`, `ACCOUNT_ACTIVATED`, `TOKEN_EXPIRED`, `NAVIGATE`

**Key Rule**: Always validate `event.origin` against the whitelist. Never send sensitive data via postMessage.

**Files**: `use-iframe-comm.ts`, `messages.ts`, `allowed-origins.ts`

---

## PSL-006: Password Reset / Account Activation Token Handling

**Symptom**: Shopify sends users to `/account/reset/<id>/<token>` and `/account/activate/<id>/<token>` - these need to be intercepted.

**Architecture**: 
- Shopify Liquid templates extract `customer_id` and `token` from the URL path and redirect to this app's `/reset-password` or `/activate-account` routes with query params.
- Edge functions (`reset-password/`, `activate-account/`) proxy the token submission to Shopify's API.
- UI states handled: `form`, `success`, `expired`, `invalid`, `missing-params`, `error`, `rate-limited`.

**Key Rule**: Tokens expire. Always handle the expired/invalid case gracefully with a clear CTA (contact support or request new link).

**Files**: `ResetPasswordPage.tsx`, `ActivateAccountPage.tsx`, `ResetPasswordForm.tsx`, `ActivateAccountForm.tsx`, `supabase/functions/reset-password/`, `supabase/functions/activate-account/`

---

## PSL-007: File Upload Architecture

**Symptom**: Need to upload license documents, enrollment proofs, tax exempt docs.

**Architecture**:
- Client compresses images via `imageCompression.ts` before upload
- `UploadFileProvider.tsx` manages upload state globally
- `file.ts` service calls the `upload-file` edge function
- Edge function stores files in Supabase storage, returns the path
- File paths stored in the `profiles` table columns (`license_document_path`, `enrollment_proof_paths`, `tax_exempt_document_path`)

**Key Rule**: Always compress images client-side before upload. Max dimensions and quality are set in `imageCompression.ts`.

**Files**: `FileUpload.tsx`, `MultiFileUpload.tsx`, `imageCompression.ts`, `UploadFileProvider.tsx`, `file.ts`, `supabase/functions/upload-file/`

---

## PSL-008: Step Navigation & Conditional Steps

**Symptom**: Different account types show different step sequences.

**Architecture**:
- `step-order.ts` defines step sequences per account type (licensed-pro, student, school-admin)
- `StepContext.tsx` manages current step and navigation
- `FormDataContext.tsx` holds cross-step data (account type determines which steps show)
- Steps are rendered inside `Auth.tsx` via a switch on the current step

**Key Rule**: When adding a new step, update `step-order.ts` for each applicable account type AND add the component to the switch in `Auth.tsx`.

**Files**: `step-order.ts`, `StepContext.tsx`, `FormDataContext.tsx`, `Auth.tsx`

---

## PSL-009: One Password Reset Email at a Time

**Symptom**: Customers tapped a reset link and got "invalid or already used", even though it was the email they had just received. Repeat taps, the forgot form, activation recovery, and the self-heal in `reset-password` each sent another email, and every new Shopify reset email kills the previous link.

**Root Cause**: The only cooldown lived in one caller (`reset-password` self-heal, 15 min). Every other sender called `recover-password` directly.

**Fix**: `recover-password` claims a slot in `reset_email_sends` (RPC `claim_reset_send`) before any Shopify write. Inside the window (default 600 s) it answers `200 { data: { sent: false, reason: "recently_sent" } }` and sends nothing. When Shopify does not accept the send, the claim is released (`release_reset_send`). Unknown emails and failed Admin lookups never claim. If the RPC is unavailable it logs `RESET_CLAIM_UNAVAILABLE` and sends anyway. `reset-password` dead-link responses carry `freshLink: "sent" | "recently_sent" | "none"`.

**Support playbook**:
- "No reset email": check spam, then `select email, last_sent_at, last_source, send_count from reset_email_sends where email = '<email>';`. Under 10 minutes since `last_sent_at` is intended. Otherwise use Stranded Accounts "Send reset" (forced: bypasses the window, still recorded as `admin_stranded`, and replaces any outstanding link).
- Many customers affected: set `RESET_EMAIL_COOLDOWN_SECONDS=0` in the function secrets (kill switch; Lovable can't edit a secret, so delete it and add it again with `0`). It takes effect in about a minute with no redeploy. Deleting the secret without re-adding it restores the 600 s default. If the cooldown code itself is at fault, revert the PR and redeploy `recover-password`.
- `recover-password` answers 429 when Shopify's own reset limit is hit (top-level `THROTTLED`, PR #14). That is Shopify's limit, not ours: the customer waits and retries.
- `RESET_RELEASE_FAILED` in logs: that one customer sees "recently sent" until the window ends; force-send if they are waiting.

**Key Rule**: Every reset email goes through `recover-password`. Do not add a second cooldown in a caller, and never send a forced reset from a customer-facing path (`force` is honored only with the service-role key).

**Files**: `supabase/functions/recover-password/index.ts`, `supabase/functions/reset-password/index.ts`, `supabase/functions/admin-stranded-accounts/index.ts`, migration `20261005224939_*`

---

## PSL-010: Admin Password Writes Bypass the Store's Password Rules

**Symptom**: New applicants (marl, paig, lind, Nov 2026) finished signup, then could not sign in with the password they had just chosen. Some looped between the reset screen and the sign-in screen.

**Root Cause**: Shopify's `customerActivateByUrl` refused the password ("Password must be different. For the security of your account you cannot use this password."). `create-customer` then fell through to the form POST and an Admin `PUT customers/{id}.json` with the same password. The Admin write is accepted and enables the account, but the storefront still refuses that password at sign-in. Shopify did not say which rule it applies; new passwords worked for every affected customer.

**Fix**: `activateByUrl` flags `passwordRefused` only for `code: INVALID` with "cannot use this password". If the account is still disabled, `create-customer` skips the form POST, Admin write, Multipass and reset email, records `password_refused`, alerts (`create-customer-password-refused-ask`) and answers 400 `password: ...`. The client empties both password fields and shows the message under Password. The resubmit is let through the "already applied" tag gate, the Helium 422 late guard and `check-email` when the customer is disabled with no orders, an earlier row has `password_refused`, and no later row succeeded. A second refusal for the same email records `password_refused_repeat`, alerts (`create-customer-password-refused-repeat`) and takes the old path, in case the refusal is not about the password.

**Key Rule**: Never force a password the storefront refused. An Admin write that succeeds does not prove the customer can sign in.

**Files**: `supabase/functions/create-customer/index.ts`, `supabase/functions/check-email/index.ts`, `src/components/registration/context/FormDataContext.tsx`, `src/components/registration/steps/CreatePasswordStep.tsx`

---

## PSL-011: EU Applicants Could Not Register

**Symptom**: German stylists (Nov 2026) said they could not apply. Their phone number was rejected and the form asked for a US state and a US license number.

**Root Cause**: Germany and most of the EU were missing from `countries`, so the form fell back to the US. The phone picker stayed on +1, so a German mobile failed validation with no hint, and the business location and school steps required a state from the US list. The geo lookup also wrote the IP country into `countryCode`, which then fought the phone country.

**Fix**: All 27 member states are in `countries` (`group: "eu"`, no subdivisions) and `country-codes.ts`. State and school state are required only where `requiresSubdivision` says the country has a list. Geo only seeds the dial code for EU visitors while the phone is empty and still on +1; the phone country drives `countryCode` and `schoolCountryCode`. EU applicants get one credential field (VAT, trade registration or qualification certificate number) and an email-only welcome opt-in. `create-customer` tags `country-xx`, blanks the province except for Ireland, and never sets SMS consent for EU applicants. `phone-e164.ts` and the functions drop the national trunk 0 (Hungary 06).

**Key Rule**: Radix `Select` calls `onValueChange("")` when its value is changed from code. Any picker seeded with `setValue` must ignore the empty value or the seed is wiped a moment later.

**Follow-up**: Every non-US lead (Canada included) was stored as `country_code = US`. The post-submit `reset()` in `FormContext.tsx` kept name, email, phone and opt-ins but not `countryCode`, so it fell back to the "US" default and the next lead ping overwrote the row. The assessing screen showed the US milestone for the same reason. `countryCode` is now kept through that reset.

**Files**: `src/data/locations.ts`, `src/data/qualifications.ts`, `src/hooks/useGeoCountry.ts`, `src/components/registration/steps/ContactBasicsStep.tsx`, `src/lib/validations/auth-schemas.ts`, `src/lib/phone-e164.ts`, `supabase/functions/create-customer/index.ts`

---

## PSL-012: UK Professionals and Salons Could Not Register

**Symptom**: No UK application ever completed. In a live test, a valid +44 mobile went through every screen, then the password step showed "We couldn't complete your registration right now." The audit row had `helium_create` failing with `HTTP 500: Internal Server Error`.

**Root Cause**: The form's country code for the United Kingdom is `UK`, and `create-customer` passed it straight into the Helium default address. Shopify only accepts ISO `GB`, and Helium turns that rejection into a bare 500. Live runs with the request rewritten in flight confirmed it: `UK` failed with and without a province, while `GB` succeeded with and without `ENG`. Students were not affected because their country is derived from the dial code (`+44` maps to `GB`). Separately, `address-details` read only `locality`, but Google returns UK towns as `postal_town`, so City was always blank after picking a UK address.

**Fix**: `create-customer` maps a submitted `UK` to `GB` before building the address. The `country-uk` tag already accepts both. `address-details` falls back to `postal_town` when there is no `locality`.

**Key Rule**: Country codes sent to Shopify or Helium must be ISO 3166 alpha-2. The form's own codes (`UK`) are display keys, not ISO codes.

**Files**: `supabase/functions/create-customer/index.ts`, `supabase/functions/address-details/index.ts`

---

## PSL-013: Reset Link Opens in a Different Browser

**Symptom**: A customer (Dec 2026) asked for a reset, "checked the new password with the eyeball", and still got "Incorrect password" again and again. No reset was ever recorded for her.

**Root Cause**: Her reset email opened in Chrome (Gmail on iPhone opens links there), but she shopped and signed in from Safari. She never submitted the reset form in Chrome. Back in Safari, autofill entered her old saved password. Over 60 days, 78 of 253 reset links opened in a different browser from the customer's last sign-in, and 8 of those (10%) never led to a reset, against 3 of 88 (3%) in the same browser. `sign_in_events` shows it: `reset_link_visit` rows with `CriOS` or `GSA/` while the `multipass-login` rows around them are another browser, and no `password_flow` row in between.

**Fix**: The "Check your email" screen says to choose the new password on the page the link opens, even in a different browser. The reset form says "Choose your new password here, then tap Reset Password." `reset-pending.ts` keeps a one-hour note that this browser asked for a link for that email; while it is set, a wrong password shows a message saying the new password only works once it is set on the page the email link opens. The note is cleared on sign-in or reset success.

**Key Rule**: Never assume the reset link opens in the browser that asked for it. Anything stored in that browser (the email hint, the pending note) may be missing on the reset page, and the reset page cannot tell the original browser it is done.

**Files**: `src/lib/reset-pending.ts`, `src/components/registration/steps/SignInForm.tsx`, `src/components/registration/ResetPasswordForm.tsx`, `src/lib/reset-email-hint.ts`

---

## PSL-014: Dead Newest Reset Link Said "Open the Newest Email"

**Symptom**: Two customers (Nov 2026) opened a reset link seconds after we sent it, and Shopify refused it (`INVALID: Invalid reset url`). The screen said "We already emailed you a newer link a few minutes ago. Open the most recent email from us" with only a Close button. There was no newer email: the one they had opened was the newest. Both reopened the same dead link 2 to 3 times and gave up.

**Root Cause**: The `reset-password` self-heal asked `recover-password` for a fresh link, but the cooldown (PSL-009) answered `recently_sent` because the dead link was itself the email we had just sent. The copy assumed a second email existed.

**Fix**: `recover-password` returns `retryAfterSeconds` with `recently_sent` (time left in the window, rounded up to whole minutes, omitted when `reset_email_sends` can't be read), and `reset-password` relays it on dead-link responses. The reset screen says "This link didn't work. If we emailed you more than once, open the most recent email from us (check spam too). Otherwise you can request a new link at {time}." "Request a new link" stays visible but disabled until that time (a timer, plus focus and visibility checks for phones), with a "Need help?" email link below. Without a time it says "in a few minutes" and the button is enabled. Once the window ends, reopening the dead link triggers a normal self-heal send.

**Why no forced send**: Contract section 4 ("Leave out a second send") and the PSL-009 Key Rule (no forced reset from a customer-facing path). Every extra email kills the previous link.

**Baseline**: In the 60 days before this change, 5 people had a rejected link and 2 of them reset within 24 hours.

**Files**: `supabase/functions/recover-password/index.ts`, `supabase/functions/reset-password/index.ts`, `src/lib/error-parser.ts`, `src/hooks/use-api-client.ts`, `src/components/registration/ResetPasswordForm.tsx`, `e2e/tests/reset-dead-link.e2e.ts`

---

## Anti-Patterns to Avoid

1. **Never use `opacity-0 animate-fade-in` for initial renders** - causes FOUC. Use it only for elements entering *after* user interaction.
2. **Never mount/unmount heavy visual layers during transitions** - pre-mount and toggle visibility.
3. **Never use SVG `feTurbulence` in animated contexts** - use CSS gradients instead.
4. **Never hardcode HSL color values in components** - use CSS variable tokens.
5. **Never render full-page skeletons inside `RegistrationLayout`** - layout already provides the shell.
6. **Never store roles on the profile table** - use a separate `user_roles` table.
7. **Never edit `src/integrations/supabase/client.ts` or `types.ts`** - auto-generated.
