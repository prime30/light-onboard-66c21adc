# Code Index

> Quick-reference map for AI agents. Read this before grepping.
> For symbol-level lookups (every component, hook, function with `path:line`, plus the import graph), see the generated `.cursor/codebase-index.md`. Regenerate it with `node "$env:USERPROFILE\.cursor\scripts\generate-codebase-index.js" .` when it looks stale.

## Architecture Overview

**App type**: Multi-step registration / auth modal for a Shopify store, embedded via iframe (and served first-party through the Shopify App Proxy at `/apps/apply`).
**Stack**: React 18 + Vite 5 + Tailwind v3 + TypeScript 5. Backend via Supabase Edge Functions (Lovable Cloud).
**Routing**: `react-router-dom` v6, routes defined in `src/App.tsx`. Auth routes nest inside `RegistrationLayout`. Basename is detected at runtime (`src/lib/router-basename.ts`).

---

## Directory Map

### `src/pages/` - Route entry points
| File | Route | Purpose |
|------|-------|---------|
| `Auth.tsx` | `/auth` | Main registration wizard (multi-step form) |
| `AuthPage.tsx` | wrapper | Provides form + step context around Auth |
| `LoginPage.tsx` | `/login` | Sign-in form (lazy loaded) |
| `AlreadyLoggedInPage.tsx` | `/already-logged-in` | Landing for customers who are already logged in |
| `ResetPasswordPage.tsx` | `/reset-password` | Shopify password reset flow |
| `ActivateAccountPage.tsx` | `/activate-account` | Shopify account activation flow |
| `NotEligiblePage.tsx` | `/not-eligible` | Shown when the customer gate rejects an applicant |
| `Reviews.tsx` | `/reviews` | Reviews page (Klaviyo reviews) |
| `BlogResaleLicense.tsx` | `/blog/resale-license` | Static blog page |
| `SsoPreviewPage.tsx` | `/sso-preview` | Preview of the Circle/Syndicate SSO handoff |
| `AdminSettingsPage.tsx` | `/admin/settings` | Admin panel (settings + analytics panels) |
| `OAuthConsentPage.tsx` | `/.lovable/oauth/consent` | OAuth consent screen for the Lovable MCP server |
| `Index.tsx` | `/` | Root redirect |
| `NotFound.tsx` | `*` | 404 |

### `src/components/registration/` - Core registration UI
| File | Purpose |
|------|---------|
| `RegistrationLayout.tsx` | Shared layout: LeftPanel + RightPanel + Outlet |
| `LeftPanel.tsx` | Dark left column with carousel, features, progress |
| `AuthToggle.tsx` | Apply / Login tab switcher |
| `AuthFooter.tsx` | Bottom nav (back/next buttons) |
| `StepIndicatorBar.tsx` | Step progress dots in header |
| `CloseButton.tsx` | Close modal button |
| `FadeText.tsx` | Thin wrapper for semantic tags (forwardRef) |
| `AuthBootFallback.tsx` | Suspense fallback - right panel skeleton only |
| `FormSkeleton.tsx` | Per-step loading skeletons (variant-based) |
| `TextSkeleton.tsx` | Inline shimmer placeholder |
| `FileUpload.tsx` | Single file upload with preview |
| `MultiFileUpload.tsx` | Multi-file upload with thumbnails |
| `FilePreviewThumbnail.tsx` | Image thumbnail for uploads |
| `FileSummary.tsx` | File metadata display |
| `MobileDragHandle.tsx` | Bottom sheet drag affordance |
| `MobileSavingProgress.tsx` | Mobile save indicator |
| `StepValidationIcon.tsx` | Check/error icon per step |
| `ActivateAccountForm.tsx` | Account activation form (signs in via theme on success) |
| `OfferCodeCard.tsx` | Shared code card (title, copyable code, expiry, shop button) behind the two cards below |
| `ProWelcomeCard.tsx` | $25 pro welcome code card (SuccessForm, ActivateAccountForm success) |
| `GuestOfferCard.tsx` | Reminder of an unused METHOD50 code from the theme's guest popup (SuccessForm) |
| `ResetPasswordForm.tsx` | Password reset form (signs in via theme on success) |
| `ActivationRecovery.tsx` | Self-service setup-link recovery when activation fails |
| `AuGeoVerificationGate.tsx` | Blocks the Australia path until AU location is verified |
| `HoneypotField.tsx` | Hidden spam-trap field |
| `InAppBrowserNotice.tsx` | Warning shown inside Instagram/TikTok/etc. webviews |
| `AdminJumpButton.tsx` | Admin-mode shortcut to jump between steps |
| `legal-content.tsx` | Terms / privacy copy |

### `src/components/registration/steps/` - Form steps (rendered inside Auth.tsx)
| File | Step |
|------|------|
| `OnboardingForm.tsx` | Landing / get-started screen |
| `AccountTypeForm.tsx` | Licensed pro / student / school |
| `ContactBasicsStep.tsx` | Name, email, phone, license number |
| `SchoolInfoStep.tsx` | School name/state + enrollment proof |
| `BusinessLocationStep.tsx` | Business address |
| `BusinessOperationStep.tsx` | Salon type selection |
| `MonthlyOrderVolumeStep.tsx` | Expected monthly order volume |
| `PreferredMethodStep.tsx` | Required multi-select pills (tags Shopify customer for Klaviyo) |
| `PreferencesStep.tsx` | Birthday, social handle |
| `TaxExemptionStep.tsx` | Tax exempt document |
| `SummaryForm.tsx` | Review all info before submit |
| `AssessingStep.tsx` | Faux "assessing" progress when auto-approval is on |
| `CreatePasswordStep.tsx` | Password, after summary (auto-approval late password flow) |
| `ScheduleStep.tsx` | Founder call booking (Calendly) |
| `ScheduleConfirmedStep.tsx` | Founder call confirmation |
| `WelcomeOfferStep.tsx` | Welcome offer / discount |
| `SuccessForm.tsx` | Post-submission confirmation, shows `ProWelcomeCard` when the welcome offer is on, or `GuestOfferCard` for METHOD50 holders |
| `SignInForm.tsx` | Login form |

### `src/components/registration/helpers/` - Left panel sub-components
| File | Purpose |
|------|---------|
| `AnimatedCounters.tsx` | OdometerCounter + RotatingStylistAvatars |
| `RotatingStylistAvatarsLight.tsx` | Light-background avatar variant |
| `CircularProgress.tsx` | Radial progress ring (top-right of left panel) |
| `MagneticFeatureBox.tsx` | Hover-magnetic feature pills |
| `MarqueeBadges.tsx` | Scrolling badge strip (exported from `helpers/index.ts`, no other importers) |
| `TestimonialCarousel.tsx` | Auto-rotating testimonial quotes |

### `src/components/registration/context/` - State management
| File | Purpose |
|------|---------|
| `FormContext.tsx` | react-hook-form provider + field persistence |
| `FormDataContext.tsx` | Cross-step form data (account type, etc.) |
| `ModeContext.tsx` | "signin" vs "signup" mode |
| `StepContext.tsx` | Current step + navigation |
| `RegistrationContext.tsx` | Combined registration state |

### `src/components/admin/` - Admin panel sections (rendered by `AdminSettingsPage.tsx`)
| File | Backing edge function |
|------|---------|
| `SubmissionsLogPanel.tsx` | `admin-list-submissions` |
| `RegistrationAnalyticsPanel.tsx` | `admin-registration-analytics` |
| `RegistrationYoYPanel.tsx` | `admin-registration-yoy` |
| `ReferralAnalyticsPanel.tsx` | `admin-referral-analytics` |
| `AdsAttributionPanel.tsx` | `admin-ads-attribution`, `meta-ads-sync` |
| `FounderCallAnalyticsPanel.tsx` | founder call fields on `registration_leads` |
| `FakeAccountAnalyticsPanel.tsx` | `admin-fake-account-analysis` |
| `CompetitorAttemptsPanel.tsx` / `CompetitorDomainsPanel.tsx` | `admin-competitor-attempts`, competitor domain list |
| `HeliumSpikeInspectorPanel.tsx` | `admin-helium-customers-range` |
| `KlaviyoBackfillPanel.tsx` | `backfill-klaviyo-completion` |
| `ResetHealthPanel.tsx` | reset / invite link health |
| `SignInHistoryPanel.tsx` | `sign-in-history`, paginated customer authentication events |
| `StorefrontTokensPanel.tsx` | `list-storefront-tokens`, `cleanup-storefront-tokens` |
| `StrandedAccountsPanel.tsx` | `admin-stranded-accounts` |

### `src/hooks/` - Custom hooks
| File | Purpose |
|------|---------|
| `messages.ts` | PostMessage types + `useCustomerLogin`, `useCloseIframe` |
| `use-iframe-comm.ts` | PostMessage communication with Shopify parent |
| `use-theme-login-result.ts` | Waits for the theme's `LOGIN_STATUS` / `CUSTOMER_DATA` reply after `USER_LOGIN` |
| `use-iframe-cart.ts` | Cart actions via the parent theme (no callers since the ring offer was removed) |
| `use-standalone-session.ts` | Already-logged-in redirect when running outside the iframe |
| `use-api-client.ts` | Fetch wrapper for edge functions |
| `use-address-autocomplete.tsx` | Google Places autocomplete |
| `useGeoCountry.ts` | IP-based country detection (ipwho.is, cached per session) |
| `useAuGeoVerification.ts` | Australia location verification (`verify-au-geo`) |
| `use-bounce-telemetry.ts` | Registration funnel bounce diagnostics |
| `use-reviews.ts` | Reviews data (`get-reviews`) |
| `use-mobile.tsx` | Responsive breakpoint detection |
| `use-modal-swipe.ts` | Bottom sheet swipe-to-dismiss |
| `use-magnetic.tsx` | Magnetic hover effect for elements |
| `use-font-loaded.tsx` | Font load detection |
| `use-safari-viewport-fix.ts` | iOS viewport height fix |
| `use-scroll.ts` | Scroll position tracking |
| `use-toast.ts` | Toast state (shadcn) |

### `src/lib/` - Utilities
| File | Purpose |
|------|---------|
| `utils.ts` | `cn()` class merger |
| `error-parser.ts` | API error response parsing (tested in `error-parser.test.ts`) |
| `imageCompression.ts` | Client-side image compression before upload |
| `scroll-to-error.ts` | Auto-scroll to first validation error |
| `pending-login.ts` | Queue for `USER_LOGIN` credentials, flushed on iframe close |
| `store-sign-in.ts` | Shared Multipass and first-party login navigation |
| `password-source.ts` | Password entry evidence without credential capture |
| `sign-in-events.ts` | Browser-reported sign-in event writer |
| `parent-origin.ts` | Safe target origin for `window.parent.postMessage` |
| `parent-breadcrumb.ts` | Posts `APPLICATION_SUBMITTED` to the theme after registration |
| `sso-context.ts` | Cross-origin SSO context from the theme |
| `standalone-session.ts` | Storefront session helpers when not in the iframe |
| `customer-gate.ts` | Client wrapper for the `customer-gate` function |
| `trusted-shopify-url.ts` | Validates Shopify-issued reset / activation URLs |
| `reset-params.ts` | Durable stash for reset / activation link params |
| `reset-email-hint.ts` | Remembers the email typed in forgot-password flows |
| `reset-pending.ts` | One-hour note that this browser asked for a reset link; switches the wrong-password copy |
| `device-context.ts` | Device / browser snapshot for failure attribution |
| `in-app-browser.ts` | Detects social in-app webviews |
| `router-basename.ts` | Runtime router basename (iframe, App Proxy, direct) |
| `app-settings.ts` | Boot-time app flags with localStorage warm start |
| `admin-mode.ts` | Admin mode toggle |
| `attribution.ts` | Ad / campaign attribution |
| `meta-tracking.ts` | Meta conversion tracking context |
| `calendly-proxy.ts` | Calendly client (`calendly-slots`, `calendly-book`) |
| `founder-call-eligibility.ts` | Founder call qualification rules |
| `phone-e164.ts` | E.164 phone formatting; drops the national trunk 0 (HU 06) for EU dial codes that use one |
| `phone-e164.test.ts` | Vitest: +1 unchanged, EU trunk prefixes, Italy keeps its leading 0 |
| `step-prefetch.ts` | Warms lazy step assets |
| `admin/support-reply.ts` | Admin support reply helper |
| `mcp/` | Lovable MCP server tools (registration, marketing consent, preferences) |
| `validations/auth-schemas.ts` | Zod schemas for auth forms; state/province and school state required only where the country has a subdivision list |
| `validations/auth-schemas.test.ts` | Vitest: EU business location and student school state optional, US/CA/AU still required |
| `validations/password-schemas.ts` | Password validation (min 5 chars) |
| `validations/file-schema.ts` | File upload validation |
| `validations/form-utils.ts` | Shared form validation helpers |
| `validations/disposable-email-domains.ts` | Disposable email blocklist |
| `validations/competitor-email-domains.ts` | Competitor email domain blocklist |

### `src/data/` - Static data
| File | Purpose |
|------|---------|
| `auth-constants.ts` | Carousel slide content + feature pills data |
| `step-order.ts` | Step sequence definitions per account type |
| `qualifications.ts` | Hairdressing qualifications and credential field copy per country; EU fallback (VAT, registration or certificate number), `licenseRequiredMessage` |
| `country-codes.ts` | Phone country codes (all 27 EU member states) |
| `locations.ts` | Countries with subdivisions (US, CA, AU, UK, IE, ZA) plus the EU (`group: "eu"`, no subdivisions); `getCountry`, `isEuCountry`, `requiresSubdivision`, `isSubdivisionOf` |
| `locations.test.ts` | Vitest: 27 EU members, subdivision helpers |
| `allowed-origins.ts` | Allowed iframe parent origins |
| `welcome-offer.ts` | $25 pro welcome code display terms, `kind` from the code prefix |
| `guest-offer.ts` | METHOD50 display terms (amount, product), mirrored from the theme's guest-offer function |

### `src/services/` - API service layer
| File | Purpose |
|------|---------|
| `address.ts` | Address autocomplete + details API calls |
| `file.ts` | File upload to edge function |

### `src/contexts/` - Global providers
| File | Purpose |
|------|---------|
| `GlobalAppProvider.tsx` | QueryClient + Tooltip + Jotai provider |
| `UploadFileProvider.tsx` | File upload state management |
| `store.ts` | Jotai atoms (global state) |

### `src/integrations/supabase/` - Supabase client (Lovable-managed)
| File | Purpose |
|------|---------|
| `client.ts` | Supabase client |
| `types.ts` | Generated database types |
| `previewAuthStorage.ts` | Auth storage for the Lovable preview |

### `supabase/functions/` - Edge functions

Each function inlines its own helpers in `index.ts` (see `mem/index.md`).

**Registration and sign-up**
| Function | Purpose |
|----------|---------|
| `create-customer/` | Creates Shopify customer + Supabase profile; activates server-side when auto-approval is on (Chain C). An enabled Shopify account (found up front, or late when Chain C can't get an activation URL) gets a 409 with Sign in / Reset password actions and never a reset email. Existing Shopify customers are found by exact email (`customerByIdentifier`, search as fallback); a Helium "email already taken" 422 soft-merges onto a not-yet-activated account instead of failing. When `customerActivateByUrl` refuses the password ("cannot use this password") and the account stays disabled, it answers 400 `password:` (audit step `password_refused`) instead of forcing it with an Admin write; the resubmit is let through the "already applied" gates. A second refusal for the same email takes the usual path (`password_refused_repeat`) |
| `track-registration-lead/` | Captures incomplete registrations and syncs to Klaviyo |
| `check-email/` | Email-exists check for ContactBasicsStep and the password step preflight. After a `password_refused` attempt it answers `exists: false` and sends no reset email |
| `check-phone/` | Phone validity + uniqueness check |
| `verify-au-geo/` | Confirms Australia applicants are in AU |
| `upload-file/` | Uploads to Supabase storage |
| `get-image/` | Reads stored images |
| `address-autocomplete/` | Google Places autocomplete proxy |
| `address-details/` | Google Places details proxy |
| `generate-discount/` | Mints the $25 pro welcome code (`PRO25-`, $100 min, 30 days, locked to the customer), one live code per customer via `welcome_offer_codes`; writes the welcome metafields and the Klaviyo `Pro Welcome Code Issued` event. Internal-only (called from create-customer, activate-account, backfill-welcome-offers) |
| `public-app-flags/` | Public read of the app_settings flags the SPA needs at boot |

**Sign-in, reset, activation** (pair with the theme contract, see `.cursor/rules/theme-boundary.mdc`)
| Function | Purpose |
|----------|---------|
| `customer-login/` | Storefront password check with throttling; records login outcome reasons |
| `multipass-login/` | Verifies password, mints a Shopify Multipass login URL |
| `reset-password/` | Shopify reset via `customerResetByUrl`; dead links self-heal through `recover-password` and report `freshLink` (plus `retryAfterSeconds` inside the cooldown) |
| `recover-password/` | Sends a Shopify reset email (`customerRecover`). One email per address per `RESET_EMAIL_COOLDOWN_SECONDS` (default 600) via `reset_email_sends`; `force` for service-role callers only (PSL-009). Inside the window it answers `recently_sent` with `retryAfterSeconds` (whole minutes, omitted if the row can't be read) |
| `activate-account/` | Shopify account activation + storefront sign-in check |
| `customer-gate/` | Circle/Syndicate SSO eligibility (at least 1 order), and the sign-in "no account" check. Exact `customerByIdentifier` lookup first, search as backup; not found only when both agree. Sign-in records `no_account_precheck` events to `sign-in-history` |
| `log-reset-landing/` | Logs what arrives on the reset screen |
| `reset-health-check/` | Weekly reset / invite link health check (pg_cron) |
| `list-storefront-tokens/`, `cleanup-storefront-tokens/` | Inspect / prune SPA-minted Storefront tokens (100 token cap) |

**Account pages via Shopify App Proxy** (`dropdeadextensions.com/apps/account/...`)
| Function | Purpose |
|----------|---------|
| `change-password/` | Change password |
| `update-tax-exempt/` | Update tax exempt status |
| `orders/` | Order note updates |

**Founder call (Calendly)**
| Function | Purpose |
|----------|---------|
| `calendly-slots/`, `calendly-book/` | Availability and booking |
| `calendly-webhook/` | No-show / cancellation webhooks |
| `setup-calendly-webhook/` | One-off webhook subscription setup |
| `tag-founder-call-attendees/` | Tags attendees in Shopify |
| `backfill-founder-calls/` | Historical booking backfill |

**Orders and ads data**
| Function | Purpose |
|----------|---------|
| `shopify-orders-webhook/` | Live Shopify order webhook into `shop_orders` |
| `setup-shopify-order-webhooks/` | Registers the order webhooks |
| `nightly-orders-sync/` | Nightly wrapper for `backfill-first-orders` (pg_cron) |
| `backfill-first-orders/` | Stamps first order data on `registration_leads` |
| `meta-ads-sync/` | Daily Meta Ads figures into `meta_ads_daily` |

**Admin panel** (email + `ADMIN_PANEL_PASSWORD` auth)
| Function | Purpose |
|----------|---------|
| `admin-toggle-setting/` | Update app_settings |
| `admin-list-submissions/` | Recent `registration_submissions` rows |
| `admin-registration-analytics/`, `admin-registration-yoy/` | Funnel and year-over-year analytics |
| `admin-referral-analytics/`, `admin-ads-attribution/` | Referral and ad attribution |
| `admin-fake-account-analysis/`, `admin-competitor-attempts/` | Fraud and competitor signals |
| `admin-stranded-accounts/` | Applicants without a usable password; reissue setup emails (forced past the reset cooldown). Action `blocked` (read-only): applicants turned away as "already has an account", classified by Shopify state and tags |
| `admin-revoke-account/` | Reject an account and revoke B2B tags in Shopify |
| `admin-fix-customer-email/` | Correct a misspelled email domain on Shopify customers (`gmail.con` to `gmail.com`). Check-only unless `apply: true`; skips mismatches and addresses already in use |
| `admin-helium-audit/`, `admin-helium-customers-range/`, `admin-backfill-helium-customers/` | Helium Customer Fields audit and backfill |

**One-off backfills and internal**
| Function | Purpose |
|----------|---------|
| `backfill-address-country/`, `backfill-customer-tags/`, `backfill-klaviyo-completion/`, `backfill-welcome-offers/` | Admin-gated data backfills. `backfill-welcome-offers` issues PRO25 codes through `generate-discount` (modes `list`, `apply`, `deactivate` for rollback, `retrack` for Klaviyo); driver `scripts/welcome-backfill.mjs` |
| `get-reviews/` | Klaviyo reviews proxy |
| `notify-error/` | Internal error notification |
| `mcp/` | Auto-generated by `@lovable.dev/mcp-js`, do not edit |
| `hello-world/` | Sample function |

### `supabase/lib/` - Legacy shared utilities

Not imported by any edge function. Functions inline their helpers instead; don't add new imports from here.

### `supabase/migrations/` - Database migrations

69 SQL migrations. Whether migrations merged from GitHub get applied is unverified (see `.cursor/rules/lovable-sync-workflow.mdc`).

### `e2e/` - Browser tests (own `package.json`, kept out of the app's dependencies)

Playwright loads the app in an iframe on a fake theme page (`http://localhost:9292`, allowlisted for dev builds) and fakes every edge function, so a run never sends email, locks an account, or touches Shopify. Runs on every PR via `.github/workflows/e2e.yml`. Locally: `cd e2e; npm ci; npx playwright install chromium; npx playwright test`.

| File | Purpose |
|------|---------|
| `fixtures.ts` | `Harness`: fake theme page, `fake(fn, reply)`, `calls(fn)` request bodies, `messages()` posted to the theme, `storeNavigations` (Multipass) |
| `tests/reset-dead-link.e2e.ts` | Dead reset link buttons for every `freshLink` value; Close and Request a new link |
| `tests/reset-and-activate.e2e.ts` | Reset signs in with the minted Multipass link, 40 character cap, hidden username field |
| `tests/sign-in-and-forgot.e2e.ts` | Sign-in outcomes and paused-until message; forgot password sent, cooldown, unknown email, outage fallback, `/login?forgot=1` first paint |
| `tests/eu-signup.e2e.ts` | German geo seeds +49, EU credential label and empty message, no state field and City/Postcode in one row, no school region; trade wording in the account type list; US$ welcome credit with a day-first date; US unchanged |
| `tests/chunk-reload.e2e.ts` | `AppErrorBoundary` reload cap for a stale tab (one reload) versus a live build with a dropped connection (two), report fields, crawlers not reported |

### `supabase/functions/_tests/` - Edge function tests (Deno)

Black-box: the harness captures the handler each function passes to `Deno.serve`, replaces `fetch` with scripted fakes for Shopify, the database, and other functions, and awaits `EdgeRuntime.waitUntil` work. No function code is changed for testing and nothing reaches the network. The `_` prefix keeps the folder from deploying as a function. Runs on PRs that touch `supabase/functions/` via `.github/workflows/functions-tests.yml`. Locally: `cd supabase/functions/_tests; deno task test`. Test files end in `_test.ts` so Vitest ignores them.

| File | Purpose |
|------|---------|
| `harness.ts` | `FakeNet` (routes, recorded calls, unmatched calls fail loudly), `FakeTable` (tiny PostgREST table), `withFunction`, `readMultipass` (decrypts and verifies a minted link) |
| `create-customer_test.ts` | Store refuses the new password: Multipass fallback and alert, or reset email when the Admin write fails; refused at activation: 400 asking for a different password, resubmit resumes (tag gate and late guard), second refusal takes the usual path, other wording unchanged; orders guard at all three points; ghost shell; 40 character cap |
| `check-phone_test.ts` | EU numbers with a trunk 0 canonicalize to E.164; +1 unchanged |
| `address-details_test.ts` | Returns `countryCode`; street order route-first for EU countries, number-first for FR and LU |
| `diag-activation_test.ts` | `probeEuAddresses`: one address per EU country on a throwaway customer, deleted in `finally`, rejections reported |
| `check-email_test.ts` | After a refused password the applicant continues with no reset email; otherwise unchanged |
| `multipass-login_test.ts` | 5 per hour cap with Retry-After, capped retries and successes not counting, minted link contents, return_to checks, unactivated, throttling |
| `recover-password_test.ts` | Cooldown claim kept on send and released when nothing was sent, unknown email, kill switch, `force` only for the service role, invited account preparation |
| `reset-password_test.ts` | Multipass from Shopify's email (never the hint), dead link self-heal for every `freshLink`, password rule errors keep the link, same password signs in |

---

## Key Files by Concern

### Styling
- `src/index.css` - All CSS variables, design tokens, animations, keyframes
- `tailwind.config.ts` - Tailwind theme extensions
- `design-system/` - Portable design system (reference only)

### Boot / Loading
- `index.html` - Static boot skeleton (CSS-only, pre-React)
- `AuthBootFallback.tsx` - React Suspense fallback (right panel only)
- `FormSkeleton.tsx` - Per-step skeletons

### Iframe Communication (contract: `C:\Users\alexm\dawn-migration\docs\contracts\apply-spa-login-handoff.md`)
- `use-iframe-comm.ts` - All postMessage logic
- `messages.ts` - Message type definitions + login / close hooks
- `use-theme-login-result.ts` - Theme login reply handling
- `src/lib/pending-login.ts` - Deferred `USER_LOGIN` queue
- `src/lib/parent-origin.ts`, `allowed-origins.ts` - Security allowlist

### Image Assets
- `src/assets/salon-hero.jpg` - Left panel hero (49KB, 576×1024)
- `src/assets/slide-products.jpg` - Carousel slide 2 (89KB, 1024×1024)
- `src/assets/slide-community.jpg` - Carousel slide 3 (100KB, 1024×1024)
- `src/assets/avatars/` - Stylist avatar thumbnails
