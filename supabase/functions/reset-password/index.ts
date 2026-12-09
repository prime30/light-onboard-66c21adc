import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";

// Bumped by every PR that changes this function, so a probe can tell which
// version is live (GitHub merges do not redeploy functions).
const FUNCTION_VERSION = "RETRYAFTER-20261209";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "X-Function-Version": FUNCTION_VERSION,
};

function sendError(statusCode: number, errors: string[], message?: string, extras?: Record<string, unknown>) {
  return new Response(
    JSON.stringify({
      success: false,
      statusCode,
      message: message || "Error",
      errorMessage: errors,
      error: errors[0],
      ...extras,
    }),
    {
      status: statusCode,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    }
  );
}

function sendSuccess<T>(data: T, message?: string) {
  return new Response(
    JSON.stringify({
      success: true,
      statusCode: 200,
      data,
      message,
    }),
    {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    }
  );
}

// Accept either:
//   - resetUrl: full Shopify reset URL (preferred - matches `customer.reset_password_url`)
//   - customerId + token: legacy shape, reconstructed below
const bodySchema = z
  .object({
    resetUrl: z.string().url().optional(),
    customerId: z.string().min(1).optional(),
    token: z.string().min(1).optional(),
    password: z.string().min(8, "Password must be at least 8 characters"),
    emailHint: z.string().email().optional(),
    // Same-site store path to land on after the post-reset Multipass sign-in.
    // Same cap as multipass-login: ad click ids make store paths long, and
    // a longer path must not reject the reset itself.
    returnTo: z.string().max(2000).optional(),
    device: z
      .object({
        type: z.string().max(20).optional(),
        width: z.number().optional(),
        height: z.number().optional(),
        inAppBrowser: z.string().max(30).nullable().optional(),
        userAgent: z.string().max(500).nullable().optional(),
      })
      .optional(),
  })
  .refine(
    (v) => !!v.resetUrl || (!!v.customerId && !!v.token),
    { message: "resetUrl or (customerId and token) is required" }
  );

const STOREFRONT_API_VERSION = "2024-10";

let cachedStorefrontToken: string | null = null;
let inflightStorefrontToken: Promise<string | null> | null = null;

async function listExistingStorefrontToken(domain: string, adminToken: string, adminVersion: string): Promise<string | null> {
  try {
    const res = await fetch(`https://${domain}/admin/api/${adminVersion}/storefront_access_tokens.json`, {
      headers: {
        "X-Shopify-Access-Token": adminToken,
        "Content-Type": "application/json",
      },
    });
    if (!res.ok) {
      console.error("Failed to list storefront tokens:", res.status, (await res.text()).slice(0, 300));
      return null;
    }
    const json = await res.json();
    const tokens: Array<{ access_token: string; title?: string }> = json?.storefront_access_tokens ?? [];
    if (!tokens.length) return null;
    // Prefer one we previously created; otherwise any.
    const preferred = tokens.find((t) => (t.title || "").startsWith("lovable-")) ?? tokens[0];
    return preferred?.access_token ?? null;
  } catch (e) {
    console.error("List storefront tokens threw:", e);
    return null;
  }
}

async function getStorefrontToken(domain: string, adminToken: string, adminVersion: string): Promise<string | null> {
  if (cachedStorefrontToken) return cachedStorefrontToken;

  const envToken = Deno.env.get("SHOPIFY_STOREFRONT_ACCESS_TOKEN");
  if (envToken && envToken.length === 32 && /^[a-f0-9]+$/i.test(envToken)) {
    cachedStorefrontToken = envToken;
    return envToken;
  }

  // Single-flight: prevent concurrent cold-start invocations on the same
  // isolate from each minting their own token and orphaning duplicates.
  if (inflightStorefrontToken) return inflightStorefrontToken;

  inflightStorefrontToken = (async () => {
    // Reuse an existing storefront access token when possible - Shopify caps
    // stores at 100 storefront tokens and minting a new one per cold start
    // will eventually 500 with "Reached storefront access token limit of 100."
    const existing = await listExistingStorefrontToken(domain, adminToken, adminVersion);
    if (existing) {
      cachedStorefrontToken = existing;
      return existing;
    }

    const res = await fetch(`https://${domain}/admin/api/${adminVersion}/graphql.json`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": adminToken,
      },
      body: JSON.stringify({
        query: `mutation StorefrontTokenCreate($title: String!) {
          storefrontAccessTokenCreate(input: { title: $title }) {
            storefrontAccessToken { accessToken }
            userErrors { field message }
          }
        }`,
        variables: { title: `lovable-storefront-${Date.now()}` },
      }),
    });

    if (!res.ok) {
      console.error("Failed to mint storefront token:", res.status, await res.text());
      return null;
    }

    const json = await res.json();
    const token = json?.data?.storefrontAccessTokenCreate?.storefrontAccessToken?.accessToken;
    if (!token) {
      console.error("No storefront token returned:", JSON.stringify(json));
      return null;
    }

    cachedStorefrontToken = token;
    return token;
  })();

  try {
    return await inflightStorefrontToken;
  } finally {
    inflightStorefrontToken = null;
  }
}

function parseShopifyCustomerId(value: string | null | undefined): string | null {
  if (!value) return null;

  const raw = value.trim();
  const pathMatch = raw.match(/\/account\/(?:reset|activate)\/(\d+)\//i);
  if (pathMatch?.[1]) return pathMatch[1];

  const gidMatch = raw.match(/(?:^|\/)Customer\/(\d+)(?:$|[?&#])/i);
  if (gidMatch?.[1]) return gidMatch[1];

  if (/^\d+$/.test(raw)) return raw;

  try {
    const decoded = atob(raw);
    const decodedMatch = decoded.match(/(?:^|\/)Customer\/(\d+)(?:$|[?&#])/i);
    if (decodedMatch?.[1]) return decodedMatch[1];
  } catch {
    // Not a base64-encoded Shopify GID.
  }

  return null;
}

async function lookupCustomerViaAdmin(
  shopDomain: string,
  adminToken: string,
  customerId: string | null,
  storefrontCustomerId: string | null
): Promise<{ email: string | null; firstName: string | null }> {
  const ids = Array.from(new Set([
    parseShopifyCustomerId(customerId),
    parseShopifyCustomerId(storefrontCustomerId),
  ].filter(Boolean))) as string[];

  for (const numericId of ids) {
    const adminRes = await fetch(
      `https://${shopDomain}/admin/api/2024-10/customers/${numericId}.json`,
      {
        headers: {
          "X-Shopify-Access-Token": adminToken,
          "Content-Type": "application/json",
        },
      }
    );
    if (adminRes.ok) {
      const j = await adminRes.json();
      return {
        email: j?.customer?.email || null,
        firstName: j?.customer?.first_name || null,
      };
    }
    console.warn("Admin REST customer lookup failed:", adminRes.status, numericId);
  }

  const gid = storefrontCustomerId?.startsWith("gid://")
    ? storefrontCustomerId
    : ids[0]
      ? `gid://shopify/Customer/${ids[0]}`
      : null;

  if (!gid) return { email: null, firstName: null };

  const gqlRes = await fetch(`https://${shopDomain}/admin/api/2024-10/graphql.json`, {
    method: "POST",
    headers: {
      "X-Shopify-Access-Token": adminToken,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      query: `query CustomerEmail($id: ID!) { customer(id: $id) { email firstName } }`,
      variables: { id: gid },
    }),
  });

  if (!gqlRes.ok) {
    console.warn("Admin GraphQL customer lookup failed:", gqlRes.status);
    return { email: null, firstName: null };
  }

  const gql = await gqlRes.json();
  return {
    email: gql?.data?.customer?.email || null,
    firstName: gql?.data?.customer?.firstName || null,
  };
}


// ---------------------------------------------------------------------------
// Failure telemetry. Every dead-end reset (missing params, rejected/expired
// token, no customer returned) is recorded against the lead row so in-app
// webview drop-off becomes measurable, and so the weekly reset-health-check
// job can spot an invite-link regression before support tickets pile up.
// Fail-open: never let telemetry break the reset response.
// ---------------------------------------------------------------------------
type FailureDevice = {
  type?: string;
  width?: number;
  height?: number;
  inAppBrowser?: string | null;
  userAgent?: string | null;
};

// When a reset link is rejected (already used, replaced by a newer email, or
// expired) the customer used to hit a dead end and had to start over. Instead
// we send a brand new link right away through the verified recovery service,
// so the newest email in their inbox always works. recover-password enforces
// the one-email-per-window cooldown, so a repeat tap does not kill the link
// that was just sent.
type FreshLinkResult = { outcome: "sent" | "recently_sent" | "failed"; retryAfterSeconds?: number };

async function sendFreshResetLink(email: string | null | undefined): Promise<FreshLinkResult> {
  const normalized = (email || "").trim().toLowerCase();
  if (!normalized) return { outcome: "failed" };
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return { outcome: "failed" };
  try {
    const res = await fetch(`${url}/functions/v1/recover-password`, {
      method: "POST",
      headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ email: normalized, source: "reset_self_heal" }),
    });
    const json = await res.json().catch(() => null) as
      | { data?: { sent?: boolean; reason?: string; retryAfterSeconds?: unknown } }
      | null;
    const outcome = !res.ok ? "failed" : json?.data?.reason === "recently_sent" ? "recently_sent" : "sent";
    const raw = json?.data?.retryAfterSeconds;
    const retryAfterSeconds =
      outcome === "recently_sent" && typeof raw === "number" && Number.isFinite(raw) && raw >= 1 && raw <= 86400
        ? raw
        : undefined;
    console.log("RESET_FRESH_LINK_SENT", JSON.stringify({ ok: res.ok, status: res.status, outcome, retryAfterSeconds: retryAfterSeconds ?? null }));
    return { outcome, retryAfterSeconds };
  } catch (err) {
    console.error("RESET_FRESH_LINK_ERROR", err instanceof Error ? err.message : String(err));
    return { outcome: "failed" };
  }
}

async function recordResetFailure(opts: {
  email: string | null | undefined;
  reason: string;
  code?: string | null;
  device?: FailureDevice;
  userAgent?: string | null;
}): Promise<void> {
  const email = (opts.email || "").trim().toLowerCase();
  if (!email) return;

  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return;

  try {
    const res = await fetch(`${url}/rest/v1/rpc/record_reset_failure`, {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        _email: email,
        _reason: opts.reason.slice(0, 60),
        _code: (opts.code || "").slice(0, 60) || null,
        _device_type: opts.device?.type?.slice(0, 20) ?? null,
        _in_app_browser: opts.device?.inAppBrowser?.slice(0, 30) ?? null,
        _user_agent: (opts.device?.userAgent || opts.userAgent || "")?.slice(0, 400) || null,
        _viewport_width:
          typeof opts.device?.width === "number" && opts.device.width > 0 && opts.device.width < 10000
            ? Math.round(opts.device.width)
            : null,
        _viewport_height:
          typeof opts.device?.height === "number" && opts.device.height > 0 && opts.device.height < 10000
            ? Math.round(opts.device.height)
            : null,
      }),
    });
    if (!res.ok) {
      console.warn("record_reset_failure failed:", res.status, (await res.text()).slice(0, 200));
    }
  } catch (e) {
    console.warn("record_reset_failure threw:", e);
  }
}

// Same as customer-login: with SHOPIFY_STOREFRONT_PRIVATE_TOKEN set, Shopify
// rate limits per buyer IP instead of counting every customer as this server.
function storefrontHeaders(publicToken: string | null, buyerIp: string | null): Record<string, string> {
  const privateToken = Deno.env.get("SHOPIFY_STOREFRONT_PRIVATE_TOKEN");
  if (privateToken) {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Shopify-Storefront-Private-Token": privateToken,
    };
    if (buyerIp) headers["Shopify-Storefront-Buyer-IP"] = buyerIp;
    return headers;
  }
  return { "Content-Type": "application/json", "X-Shopify-Storefront-Access-Token": publicToken ?? "" };
}

// Verify an email + password pair against the store and return a session.
async function storefrontSignIn(
  domain: string,
  storefrontToken: string | null,
  buyerIp: string | null,
  email: string,
  password: string,
): Promise<{ accessToken: string; expiresAt: string } | null> {
  try {
    const res = await fetch(`https://${domain}/api/${STOREFRONT_API_VERSION}/graphql.json`, {
      method: "POST",
      headers: storefrontHeaders(storefrontToken, buyerIp),
      body: JSON.stringify({
        query: `mutation t($input: CustomerAccessTokenCreateInput!) { customerAccessTokenCreate(input: $input) { customerAccessToken { accessToken expiresAt } customerUserErrors { code message } } }`,
        variables: { input: { email, password } },
      }),
    });
    if (!res.ok) return null;
    const j = await res.json();
    const t = j?.data?.customerAccessTokenCreate?.customerAccessToken;
    return t?.accessToken ? { accessToken: t.accessToken, expiresAt: t.expiresAt } : null;
  } catch {
    return null;
  }
}

// Shopify Multipass token: AES-256-CBC encrypt the customer JSON with the
// first half of SHA256(secret), then HMAC-SHA256 the ciphertext with the
// second half. URL-safe base64 of IV+ciphertext+signature.
// Inlined copy of multipass-login's builder (edge functions cannot share code).
function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function buildMultipassUrl(domain: string, secret: string, customerData: Record<string, unknown>): Promise<string> {
  const enc = new TextEncoder();
  const keyBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(secret)));
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const aesKey = await crypto.subtle.importKey("raw", keyBytes.slice(0, 16), { name: "AES-CBC" }, false, ["encrypt"]);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv }, aesKey, enc.encode(JSON.stringify(customerData))));
  const payload = new Uint8Array(iv.length + ciphertext.length);
  payload.set(iv, 0);
  payload.set(ciphertext, iv.length);
  const hmacKey = await crypto.subtle.importKey("raw", keyBytes.slice(16, 32), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", hmacKey, payload));
  const token = new Uint8Array(payload.length + signature.length);
  token.set(payload, 0);
  token.set(signature, payload.length);
  return `https://${domain}/account/login/multipass/${toBase64Url(token)}`;
}

// Same-site paths only: "/x" ok; "//host" and "/\host" are off-site.
function isSameSitePath(p: string): boolean {
  return /^\/(?![\/\\])/.test(p) && !/[\\\s]/.test(p);
}

const RESET_BY_URL_MUTATION = `
  mutation customerResetByUrl($resetUrl: URL!, $password: String!) {
    customerResetByUrl(resetUrl: $resetUrl, password: $password) {
      customer { id email firstName }
      customerAccessToken { accessToken expiresAt }
      customerUserErrors { code field message }
    }
  }
`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return sendError(405, ["Method not allowed"]);
  }

  const SHOPIFY_STORE_DOMAIN = Deno.env.get("SHOPIFY_STORE_DOMAIN");
  const ADMIN_TOKEN = Deno.env.get("SHOPIFY_ADMIN_ACCESS_TOKEN");
  const ADMIN_VERSION = Deno.env.get("SHOPIFY_ADMIN_API_VERSION") || "2024-10";

  if (!SHOPIFY_STORE_DOMAIN || !ADMIN_TOKEN) {
    console.error("Missing Shopify config", {
      hasDomain: !!SHOPIFY_STORE_DOMAIN,
      hasAdmin: !!ADMIN_TOKEN,
    });
    return sendError(500, ["Server configuration error"]);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return sendError(400, ["Invalid JSON body"]);
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    const errors = parsed.error.issues.map((i) => i.message);
    // Log the shape of what arrived (never the password). Missing token /
    // customerId / resetUrl means the storefront handoff was lost before the
    // user ever got to submit, which is otherwise invisible in logs.
    const shape = (body ?? {}) as Record<string, unknown>;
    console.error(
      "RESET_PARAMS_MISSING",
      JSON.stringify({
        hasResetUrl: !!shape.resetUrl,
        hasToken: !!shape.token,
        hasCustomerId: !!shape.customerId,
        hasPassword: !!shape.password,
        userAgent: req.headers.get("user-agent")?.slice(0, 200) ?? null,
        issues: errors,
      })
    );
    const shapeEmail = typeof shape.emailHint === "string" ? shape.emailHint : null;
    await recordResetFailure({
      email: shapeEmail,
      reason: "missing_params",
      device: shape.device as FailureDevice | undefined,
      userAgent: req.headers.get("user-agent"),
    });
    return sendError(400, errors, "Validation failed");
  }

  const { resetUrl: providedResetUrl, customerId, token, password, emailHint, device, returnTo } = parsed.data;


  // Account-invite emails carry an ACTIVATION url (/account/activate/{id}/{token}).
  // customerResetByUrl does not accept those: it fails and the password is never
  // saved. Delegate to the single activation implementation, which verifies the
  // customer reaches `enabled` and refuses false success responses.
  if (providedResetUrl && /\/account\/activate\//i.test(providedResetUrl)) {
    try {
      const supabaseUrl = Deno.env.get("SUPABASE_URL");
      const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
      if (!supabaseUrl || !anonKey) {
        return sendError(500, ["Server configuration error"]);
      }
      const activateRes = await fetch(`${supabaseUrl}/functions/v1/activate-account`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: anonKey,
          Authorization: `Bearer ${anonKey}`,
        },
        body: JSON.stringify({ activationUrl: providedResetUrl, password }),
      });
      const activationBody = await activateRes.text();
      return new Response(activationBody, {
        status: activateRes.status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    } catch (e) {
      console.error("Activation via reset-password threw:", e);
      return sendError(500, ["An unexpected error occurred. Please try again."]);
    }
  }

  const usePrivateToken = !!Deno.env.get("SHOPIFY_STOREFRONT_PRIVATE_TOKEN");
  const storefrontToken = usePrivateToken ? null : await getStorefrontToken(SHOPIFY_STORE_DOMAIN, ADMIN_TOKEN, ADMIN_VERSION);
  if (!usePrivateToken && !storefrontToken) {
    return sendError(500, ["Server configuration error"]);
  }
  const buyerIp = req.headers.get("cf-connecting-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || null;

  // Prefer the URL Shopify gave us verbatim (via `customer.reset_password_url`
  // in the email Liquid). Fall back to reconstructing for legacy callers.
  let resetUrl: string;
  let resetCustomerId: string | null = null;
  if (providedResetUrl) {
    resetUrl = providedResetUrl;
    resetCustomerId = parseShopifyCustomerId(providedResetUrl);
  } else {
    const numericId = parseShopifyCustomerId(customerId) ?? customerId!;
    resetCustomerId = numericId;
    resetUrl = `https://${SHOPIFY_STORE_DOMAIN}/account/reset/${numericId}/${token}`;
  }

  try {
    const response = await fetch(
      `https://${SHOPIFY_STORE_DOMAIN}/api/${STOREFRONT_API_VERSION}/graphql.json`,
      {
        method: "POST",
        headers: storefrontHeaders(storefrontToken, buyerIp),
        body: JSON.stringify({
          query: RESET_BY_URL_MUTATION,
          variables: { resetUrl, password },
        }),
      }
    );

    if (!response.ok) {
      const text = await response.text();
      console.error("Storefront API HTTP error:", response.status, text.substring(0, 500));
      if (response.status === 401 || response.status === 403) {
        cachedStorefrontToken = null;
      }
      if (response.status === 429) {
        return sendError(429, ["Too many attempts. Please wait a moment."], "Rate limited");
      }
      return sendError(502, ["Unable to reach the store. Please try again."], "Upstream error");
    }

    const json = await response.json();

    if (json.errors?.length) {
      console.error("Storefront GraphQL errors:", JSON.stringify(json.errors));
      return sendError(400, ["Unable to reset password. The link may be expired or invalid."], "Reset failed");
    }

    const result = json.data?.customerResetByUrl;
    const userErrors = result?.customerUserErrors ?? [];

    if (userErrors.length > 0) {
      const first = userErrors[0];
      const code: string = first.code || "";
      const msg: string = (first.message || "").toLowerCase();

      // Surface dead links in logs so support cases stop being invisible.
      console.error(
        "RESET_TOKEN_REJECTED",
        JSON.stringify({
          code,
          message: (first.message || "").slice(0, 200),
          customerId: resetCustomerId,
          userAgent: req.headers.get("user-agent")?.slice(0, 200) ?? null,
        })
      );


      // Shopify sends "Password must be different" both for the current
      // password and for passwords its security rules refuse outright. Signing
      // in with it tells the two apart.
      const isSamePassword =
        msg.includes("must be different") ||
        msg.includes("used before") ||
        msg.includes("previously used") ||
        msg.includes("same as your current");
      if (isSamePassword) {
        let signInEmail = (emailHint || "").trim().toLowerCase() || null;
        if (!signInEmail && ADMIN_TOKEN) {
          try {
            const c = await lookupCustomerViaAdmin(SHOPIFY_STORE_DOMAIN, ADMIN_TOKEN, resetCustomerId, null);
            signInEmail = c.email?.toLowerCase() ?? null;
          } catch { /* fall through */ }
        }
        const login = signInEmail ? await storefrontSignIn(SHOPIFY_STORE_DOMAIN, storefrontToken, buyerIp, signInEmail, password) : null;
        await recordResetFailure({
          email: signInEmail || emailHint,
          reason: login ? "same_password_signed_in" : "same_password_signin_failed",
          code: `${code}:${(first.message || "").slice(0, 40)}`,
          device,
          userAgent: req.headers.get("user-agent"),
        });
        console.log("RESET_SAME_PASSWORD", JSON.stringify({ customerId: resetCustomerId, signedIn: !!login }));
        if (login) {
          return sendSuccess(
            { reset: true, samePassword: true, email: signInEmail, firstName: null, accessToken: login.accessToken, expiresAt: login.expiresAt },
            "That is already your password. Signing you in."
          );
        }
        return sendError(400, [
          "The store won't accept this password for security reasons. Tap Try Again and choose a different password, one you don't use on other sites.",
        ], "Password refused");
      }

      const isExpired = msg.includes("expired") || code === "EXPIRED";
      const isDeadLink = isExpired || code === "TOKEN_INVALID" || msg.includes("invalid reset url") || msg.includes("invalid");

      await recordResetFailure({
        email: emailHint,
        reason: isExpired ? "token_expired" : "token_rejected",
        // Keep Shopify's message too, so a password-rule rejection can never
        // again be mistaken for a dead link.
        code: `${code}:${(first.message || "").slice(0, 40)}`,
        device,
        userAgent: req.headers.get("user-agent"),
      });

      // Self-heal dead links by emailing a fresh one. Every new email kills the
      // previous link; recover-password's cooldown answers "recently_sent"
      // instead of sending again, so a repeat tap keeps the newest link alive.
      const freshResult: FreshLinkResult = isDeadLink ? await sendFreshResetLink(emailHint) : { outcome: "failed" };
      const fresh = freshResult.outcome;
      const freshLink = fresh === "failed" ? "none" : fresh;
      const freshExtras = freshResult.retryAfterSeconds === undefined
        ? { freshLink }
        : { freshLink, retryAfterSeconds: freshResult.retryAfterSeconds };
      const freshNote = fresh === "sent"
        ? " We just emailed you a fresh link. Open the newest email from us, older ones stop working."
        : fresh === "recently_sent"
          ? " We already emailed you a newer link a few minutes ago. Open the most recent email from us (check spam too). Older emails no longer work."
          : " Please request a new password reset.";

      // Map Shopify error codes to friendly states the client recognises.
      if (isExpired) {
        return sendError(400, [
          `This reset link has expired.${freshNote}`,
        ], "Link expired", freshExtras);
      }
      if (isDeadLink) {
        return sendError(400, [
          `This reset link is invalid or has already been used.${freshNote}`,
        ], "Invalid reset link", freshExtras);
      }
      if (code === "PASSWORD_STARTS_OR_ENDS_WITH_WHITESPACE") {
        return sendError(400, ["Password cannot start or end with whitespace."], "Invalid password");
      }
      if (code === "TOO_SHORT" || msg.includes("too short")) {
        return sendError(400, ["Password must be at least 8 characters."], "Invalid password");
      }
      // Fallback - surface Shopify's message but keep it short.
      return sendError(400, [first.message || "Unable to reset password."], "Reset failed");
    }

    if (!result?.customer?.id) {
      console.error("Storefront returned no customer:", JSON.stringify(result));
      await recordResetFailure({
        email: emailHint,
        reason: "no_customer",
        device,
        userAgent: req.headers.get("user-agent"),
      });
      return sendError(400, [
        "Unable to reset password. The link may be expired or invalid.",
      ], "Reset failed");
    }

    let email: string | null = result.customer.email ?? null;
    let firstName: string | null = result.customer.firstName ?? null;

    // Storefront API quirk: customerResetByUrl can return a customer with
    // email/firstName as null for legacy accounts and certain access scopes.
    // Without an email the SPA can't auto-sign-in (it bails before sending
    // USER_LOGIN to the parent storefront and the user has to log in again
    // manually). Best-effort Admin API lookup mirrors what activate-account
    // already does - fail-open, the reset itself already succeeded.
    if (!email) {
      const adminToken = Deno.env.get("SHOPIFY_ADMIN_ACCESS_TOKEN");
      if (adminToken) {
        try {
          const adminCustomer = await lookupCustomerViaAdmin(
            SHOPIFY_STORE_DOMAIN,
            adminToken,
            resetCustomerId,
            result.customer.id || null
          );
          if (adminCustomer.email) {
            console.warn(
              "[reset-password] Email recovered via Admin API fallback (Storefront returned null)"
            );
          }
          email = email || adminCustomer.email;
          firstName = firstName || adminCustomer.firstName;
        } catch (e) {
          console.warn("Admin customer lookup threw:", e);
        }
      } else {
        console.warn(
          "Admin access token unset - cannot recover customer email; auto-sign-in will be skipped on the client."
        );
      }
    }

    // Sign the customer in from here instead of re-checking the new password.
    // Holding a reset link Shopify just accepted already proves who they are,
    // and a separate password check can be refused by the store right after a
    // reset (seen on accounts with many failed attempts). Only Shopify's own
    // email for this customer is used, never the client-supplied hint.
    let multipassUrl: string | null = null;
    const MULTIPASS_SECRET = Deno.env.get("SHOPIFY_MULTIPASS_SECRET");
    // `email` here is Shopify-sourced only (reset response or Admin lookup).
    const shopifyEmail = email;
    if (MULTIPASS_SECRET && shopifyEmail) {
      try {
        const customerData: Record<string, unknown> = {
          email: shopifyEmail.trim().toLowerCase(),
          created_at: new Date().toISOString(),
        };
        if (returnTo && isSameSitePath(returnTo)) customerData.return_to = returnTo;
        multipassUrl = await buildMultipassUrl(SHOPIFY_STORE_DOMAIN, MULTIPASS_SECRET, customerData);
      } catch (e) {
        console.warn("RESET_MULTIPASS_FAILED", e instanceof Error ? e.message : String(e));
      }
    }

    console.log("RESET_OK", JSON.stringify({
      customerId: resetCustomerId,
      hasEmail: !!email,
      // Shopify returns a session token when it accepted the new password.
      hasAccessToken: !!result.customerAccessToken?.accessToken,
      multipass: !!multipassUrl,
    }));

    // Permanent record of the success, so a later "I reset it and still can't
    // get in" support case can be checked against facts instead of guesses.
    await recordResetFailure({
      email: email || emailHint,
      reason: "reset_succeeded",
      device,
      userAgent: req.headers.get("user-agent"),
    });

    return sendSuccess(
      {
        reset: true,
        email,
        firstName,
        accessToken: result.customerAccessToken?.accessToken ?? null,
        expiresAt: result.customerAccessToken?.expiresAt ?? null,
        multipassUrl,
      },
      "Password has been reset successfully"
    );
  } catch (error) {
    console.error("Reset password error:", error);
    try {
      const u = Deno.env.get("SUPABASE_URL");
      const k = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      if (u && k) {
        void fetch(`${u}/functions/v1/notify-error`, {
          method: "POST",
          headers: { Authorization: `Bearer ${k}`, apikey: k, "Content-Type": "application/json" },
          body: JSON.stringify({
            source: "reset-password",
            message: error instanceof Error ? error.message : String(error),
            context: { stack: error instanceof Error ? error.stack?.slice(0, 2000) : null },
          }),
        }).catch(() => {});
      }
    } catch { /* never throw */ }
    if (error instanceof TypeError && error.message.includes("fetch")) {
      return sendError(503, ["Unable to connect to the store. Please try again in a moment."], "Connection error");
    }
    return sendError(500, ["An unexpected error occurred. Please try again."]);
  }
});
