import { useCallback, useEffect, useId, useState } from "react";

import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Lock, Check, Loader2, AlertTriangle, RefreshCw, ArrowUpRight } from "lucide-react";
import { useAtom } from "jotai";
import { Button } from "@/components/ui/button";
import { FadeText } from "./FadeText";
import { TextInput } from "@/components/TextInput";
import { useGlobalApp } from "@/contexts";
import { useCloseIframe } from "@/hooks/messages";
import { useApiClient } from "@/hooks/use-api-client";
import { customerAtom } from "@/contexts/store";
import { saveStoredSession } from "@/lib/standalone-session";
import { finishSigningIn, multipassReturnPath, openMultipassUrl } from "@/lib/store-sign-in";
import {
  resetPasswordSchema,
  ResetPasswordFormData,
} from "@/lib/validations/password-schemas";
import { isTrustedShopifyUrl } from "@/lib/trusted-shopify-url";
import { withBasename } from "@/lib/router-basename";
import { getResetEmailHint, clearResetEmailHint } from "@/lib/reset-email-hint";
import { clearResetPending } from "@/lib/reset-pending";
import { clearResetParams } from "@/lib/reset-params";
import { getDeviceContext } from "@/lib/device-context";
import { InAppBrowserNotice } from "./InAppBrowserNotice";
import { ActivationRecovery } from "./ActivationRecovery";
import { themeLoginFailureCopy, useThemeLoginResult } from "@/hooks/use-theme-login-result";
import type { FreshLink } from "@/lib/error-parser";

type FormState =
  | "form"
  | "success"
  | "expired"
  | "invalid"
  | "missing-params"
  | "error"
  | "rate-limited";

interface ResetPasswordFormProps {
  token: string | null;
  customerId: string | null;
  resetUrl?: string | null;
  emailHint?: string | null;
}

type AutoLoginStatus = "idle" | "succeeded" | "failed" | "rate_limited";

export function ResetPasswordForm({ token, customerId, resetUrl, emailHint }: ResetPasswordFormProps) {
  const { isInIframe, sendMessage } = useGlobalApp();
  const { closeIframe } = useCloseIframe();
  const { apiCall } = useApiClient();
  const [, setCustomer] = useAtom(customerAtom);

  // Valid if either a trusted full reset URL is present, or both legacy params.
  // Reject reset_url values that don't point at one of our known Shopify hosts  - 
  // prevents the iframe from POSTing the user's new password to an attacker-
  // controlled origin if the link was tampered with.
  const resetUrlIsTrusted = !resetUrl || isTrustedShopifyUrl(resetUrl);
  const safeResetUrl = resetUrlIsTrusted ? resetUrl : null;
  const hasParams = !!safeResetUrl || (!!token && !!customerId);
  const [formState, setFormState] = useState<FormState>(
    !resetUrlIsTrusted ? "invalid" : hasParams ? "form" : "missing-params"
  );
  const [serverError, setServerError] = useState<string>("");
  // What the server did about a dead link: emailed a replacement now, one was
  // already emailed inside the cooldown, or nothing.
  const [freshLink, setFreshLink] = useState<FreshLink>("none");
  const freshLinkEmail = emailHint ?? getResetEmailHint() ?? null;
  // Inside the resend cooldown: when a new link can be requested, rounded up
  // to the whole minute so the shown time is never earlier than the unlock.
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const canRequest = retryAt === null || now >= retryAt;
  const cooldownBodyId = useId();
  // Phones pause timers in background tabs, so focus and visibility also
  // re-check the time.
  useEffect(() => {
    if (retryAt === null || now >= retryAt) return;
    const tick = () => setNow(Date.now());
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    const timer = window.setTimeout(tick, retryAt - Date.now() + 50);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", tick);
    };
  }, [retryAt, now]);
  
  const [resetCustomer, setResetCustomer] = useState<{
    firstName: string | null;
    email: string | null;
  }>({ firstName: null, email: null });
  const [autoLoginStatus, setAutoLoginStatus] = useState<AutoLoginStatus>("idle");
  const themeLogin = useThemeLoginResult(
    isInIframe && formState === "success" && autoLoginStatus === "succeeded"
  );
  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm<ResetPasswordFormData>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { password: "", confirmPassword: "" },
  });

  const [passwordValue, confirmValue] = useWatch({
    control,
    name: ["password", "confirmPassword"],
  });
  const passwordsMatch =
    !!passwordValue &&
    !!confirmValue &&
    passwordValue === confirmValue;
  const showMismatch =
    !!confirmValue && !!passwordValue && passwordValue !== confirmValue;

  const onSubmit = handleSubmit(async (data) => {
    setServerError("");

    // Edge functions wrap payloads as { success, statusCode, data }, and
    // apiCall returns the whole body as `data`, so the real payload lives
    // one level deeper at `data.data`.
    const result = await apiCall<{
      data?: {
        reset?: boolean;
        email?: string | null;
        firstName?: string | null;
        accessToken?: string | null;
        expiresAt?: string | null;
        multipassUrl?: string | null;
      };
    }>(
      `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/reset-password`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(safeResetUrl
            ? { resetUrl: safeResetUrl }
            : { customerId, token }),
          password: data.password,
          // Device / in-app-browser context so failed resets are attributable
          // (see registration_leads.reset_failure_* columns).
          emailHint: emailHint ?? getResetEmailHint() ?? undefined,
          device: getDeviceContext(),
          returnTo: multipassReturnPath(),
        }),
      }
    );

    if (result.success) {
      const payload = result.data?.data;

      // Shopify's Storefront API can return customer.email = null from
      // customerResetByUrl for certain account states / access scopes
      // (legacy customers, etc.). Fall back to the email the user typed
      // into "Forgot password?" earlier in this same browser session,
      // captured by SignInForm via setResetEmailHint().
      const customerEmail =
        payload?.email ?? emailHint ?? getResetEmailHint() ?? null;
      // Hint is single-use - clear regardless of which path resolved it
      // so a subsequent reset attempt with a different email isn't
      // contaminated.
      clearResetEmailHint();
      clearResetPending();
      // Link is single use: drop the stashed params so a later visit without
      // params never replays a consumed token.
      clearResetParams();

      setResetCustomer({
        firstName: payload?.firstName ?? null,
        email: customerEmail,
      });
      sendMessage("PASSWORD_RESET_SUCCESS", {
        customerId,
        email: customerEmail,
      });

      // Defensive: even with the hint fallback, if we still have no email
      // (e.g. user opened the reset link in a different browser/session),
      // there's no way to auto-sign-in. Drop to success with manual-login
      // copy.
      if (!customerEmail) {
        setAutoLoginStatus("failed");
        setFormState("success");
        return;
      }

      setAutoLoginStatus("idle");

      if (isInIframe) {
        // Mark that we're sitting on the success screen so the global
        // CUSTOMER_DATA handler doesn't yank us to /already-logged-in
        // when the parent theme reloads in its newly-authed state.
        try {
          sessionStorage.setItem("dde_on_success_screen", "1");
        } catch {
          // ignore storage failures
        }
        // Preferred: the reset step already minted a Multipass sign-in, since
        // the accepted reset link proves who this is. No second password check
        // that the store can refuse right after a reset.
        if (payload?.multipassUrl && openMultipassUrl(payload.multipassUrl)) {
          setAutoLoginStatus("succeeded");
          setFormState("success");
          return;
        }
        // Fallback: use exactly the password Shopify just accepted.
        const navigating = await finishSigningIn(customerEmail, data.password, {
          context: "password_reset",
          attemptId: crypto.randomUUID(),
          passwordSource: "new_password",
          evidence: "new_password",
        });
        setAutoLoginStatus(navigating ? "succeeded" : "rate_limited");
        setFormState("success");
      } else {
        // Standalone: prefer the access token returned directly by
        // customerResetByUrl (already a fresh, valid Storefront token).
        // Falls back to a customer-login exchange if Shopify didn't issue
        // one (some legacy account states).
        let accessToken = payload?.accessToken ?? null;
        let expiresAt = payload?.expiresAt ?? null;
        let loginFailedCode: number | undefined;

        if (!accessToken) {
          const loginResult = await apiCall<{
            data?: { accessToken?: string; expiresAt?: string };
          }>(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/customer-login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              email: customerEmail,
              password: data.password,
              passwordSource: "new_password",
              evidence: "new_password",
            }),
          });
          const session = loginResult.success ? loginResult.data?.data : undefined;
          if (session?.accessToken) {
            accessToken = session.accessToken;
            expiresAt = session.expiresAt ?? null;
          } else {
            loginFailedCode = (loginResult as { statusCode?: number }).statusCode;
          }
        }

        if (accessToken) {
          saveStoredSession({
            accessToken,
            expiresAt: expiresAt ?? undefined,
            email: customerEmail,
            firstName: payload?.firstName ?? null,
          });
          setCustomer({
            isLoggedIn: true,
            accessToken,
            expiresAt,
            email: customerEmail,
            firstName: payload?.firstName ?? null,
          });
          setAutoLoginStatus("succeeded");
        } else {
          setAutoLoginStatus(loginFailedCode === 429 ? "rate_limited" : "failed");
        }
        // Always reach the success screen - password IS reset; the inline
        // note explains the auto-login outcome if it didn't take.
        setFormState("success");
      }
    } else {
      const failResult = result as { error: string; statusCode: number; freshLink?: FreshLink; retryAfterSeconds?: number };
      const errorMsg = failResult.error || "";
      const fresh: FreshLink =
        failResult.freshLink ??
        (errorMsg.includes("emailed you a newer link")
          ? "recently_sent"
          : errorMsg.includes("emailed you a fresh link")
            ? "sent"
            : "none");
      setFreshLink(fresh);
      const sentAt = Date.now();
      setNow(sentAt);
      setRetryAt(
        fresh === "recently_sent" && failResult.retryAfterSeconds
          ? Math.ceil((sentAt + failResult.retryAfterSeconds * 1000) / 60000) * 60000
          : null
      );
      if (errorMsg.includes("expired")) {
        clearResetParams();
        setFormState("expired");
      } else if (errorMsg.includes("invalid") || errorMsg.includes("already been used")) {
        clearResetParams();
        setFormState("invalid");
      } else if (failResult.statusCode === 429) {
        setFormState("rate-limited");
      } else {
        setServerError(errorMsg);
        setFormState("error");
      }
    }
  });

  const handleRetry = useCallback(() => {
    setServerError("");
    setFormState("form");
  }, []);

  const handleClose = useCallback(() => {
    if (isInIframe) {
      closeIframe();
    } else {
      window.location.href = withBasename("/");
    }
  }, [isInIframe, closeIframe]);

  // Sends the user back to the sign-in screen where the "Forgot password?"
  // flow lives. Works identically inside the iframe and standalone - the
  // /login route is the canonical entry point for requesting a fresh link.
  const handleRequestNewLink = useCallback(() => {
    window.location.assign(withBasename("/login?forgot=1"));
  }, []);

  // Once a fresh link is in their inbox, closing is the next step. Inside the
  // resend cooldown another request would only hit the cooldown, so "Request a
  // new link" stays disabled until the time shown in the body text.
  const deadLinkActions = () => {
    const closeLabel = isInIframe ? "Close" : "Back to store";
    const linkEmailed = freshLink === "sent" || freshLink === "recently_sent";
    const inCooldown = freshLink === "recently_sent" && !canRequest;
    const requestNewLink = () => {
      if (inCooldown) return;
      handleRequestNewLink();
    };
    const primary = linkEmailed
      ? { label: closeLabel, onClick: handleClose }
      : { label: "Request a new link", onClick: requestNewLink };
    const secondary = linkEmailed
      ? { label: "Request a new link", onClick: requestNewLink }
      : { label: closeLabel, onClick: handleClose };
    const isCooldownScreen = freshLink === "recently_sent";
    return (
      <div className="w-full space-y-2">
        <Button
          onClick={primary.onClick}
          className="w-full h-button rounded-full bg-foreground text-background hover:bg-foreground/90 font-medium text-base"
        >
          {primary.label}
        </Button>
        <Button
          onClick={secondary.onClick}
          variant="ghost"
          disabled={isCooldownScreen && inCooldown}
          aria-describedby={isCooldownScreen ? cooldownBodyId : undefined}
          className="w-full h-button rounded-full text-foreground/60 hover:text-foreground hover:bg-transparent font-medium text-sm disabled:opacity-40"
        >
          {secondary.label}
        </Button>
        {isCooldownScreen && (
          <>
            <span className="sr-only" aria-live="polite">
              {retryAt !== null && canRequest ? "You can request a new link now." : ""}
            </span>
            <div className="flex justify-center pt-2">
              <a
                href="mailto:hello@dropdeadextensions.com"
                className="group inline-flex items-center gap-1.5 sm:gap-2.5 min-h-[44px] px-4 rounded-xl bg-transparent border border-foreground/10 hover:border-foreground/20 hover:bg-foreground/5 transition-all duration-300 active:scale-95"
              >
                <span className="text-xs font-medium text-foreground/80">Need help?</span>
                <ArrowUpRight className="w-3 h-3 text-foreground/40 group-hover:text-foreground/70 transition-all duration-300" />
              </a>
            </div>
          </>
        )}
      </div>
    );
  };

  const cooldownCopy = () => {
    const tail =
      retryAt === null
        ? "in a few minutes."
        : canRequest
          ? "now."
          : `at ${new Date(retryAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace(/\s/g, "\u00A0")}.`;
    return (
      <span id={cooldownBodyId}>
        If we emailed you more than once, open the most recent email from us (check spam too). Otherwise you can
        request a new link {tail}
      </span>
    );
  };


  // Success state
  if (formState === "success") {
    const autoLoginNote =
      autoLoginStatus === "rate_limited"
        ? "Too many sign-in attempts - please log in manually in a moment."
        : autoLoginStatus === "failed"
          ? "Couldn't sign you in automatically - please log in with your new password."
          : null;

    const ctaLabel = autoLoginStatus === "failed" || autoLoginStatus === "rate_limited"
      ? "Go to login"
      : isInIframe
        ? "Close and continue shopping"
        : "Continue to store";

    const handleSuccessCta = () => {
      if (autoLoginStatus === "failed" || autoLoginStatus === "rate_limited") {
        window.location.href = withBasename("/login");
        return;
      }
      if (isInIframe) {
        closeIframe();
        return;
      }
      window.location.href = withBasename("/");
    };

    return (
      <div className="flex-1 flex flex-col items-center justify-center px-5 md:px-6 lg:px-8 text-center space-y-6 max-w-[38rem] mx-auto w-full animate-step-enter-right">
        <div className="w-16 h-16 rounded-full bg-success/15 flex items-center justify-center">
          <Check className="w-8 h-8 text-success" />
        </div>
        <div className="space-y-2">
          <FadeText as="h1" className="font-termina font-medium uppercase text-2xl sm:text-3xl text-foreground leading-[1.1]">
            {resetCustomer.firstName
              ? `You're all set, ${resetCustomer.firstName}`
              : "Password reset"}
          </FadeText>
          <FadeText as="p" className="text-sm sm:text-base text-muted-foreground/70 leading-relaxed">
            Your password has been changed successfully.
            {autoLoginStatus === "succeeded" ? (
              isInIframe ? (
                themeLogin.result === "pending" || themeLogin.result === "idle" ? (
                  <> Signing you in to the store…</>
                ) : themeLogin.result === "confirmed" ? (
                  <> You're signed in{resetCustomer.email ? <> as <span className="text-foreground/80 break-words">{resetCustomer.email}</span></> : null}.</>
                ) : themeLogin.result === "failed" ? (
                  <> {themeLoginFailureCopy(themeLogin.reason)}</>
                ) : (
                  <> Close this window to continue. If you're not signed in, log in{resetCustomer.email ? <> with <span className="text-foreground/80 break-words">{resetCustomer.email}</span></> : null} and your new password.</>
                )
              ) : (
                <> You're signed in{resetCustomer.email ? <> as <span className="text-foreground/80">{resetCustomer.email}</span></> : null}.</>
              )
            ) : (
              <> You can now log in{resetCustomer.email ? <> with <span className="text-foreground/80">{resetCustomer.email}</span></> : <> with your new password</>}.</>
            )}
          </FadeText>
          {autoLoginNote && (
            <FadeText as="p" className="text-xs text-muted-foreground/60 leading-relaxed pt-1">
              {autoLoginNote}
            </FadeText>
          )}
        </div>
        <Button
          onClick={handleSuccessCta}
          className="w-full h-button rounded-full bg-foreground text-background hover:bg-foreground/90 font-medium text-base"
        >
          {ctaLabel}
        </Button>
      </div>
    );
  }

  // Expired state
  if (formState === "expired") {
    return (
      <div className="flex-1 flex flex-col items-center justify-center px-5 md:px-6 lg:px-8 text-center space-y-6 max-w-[38rem] mx-auto w-full animate-step-enter-right">
        <div className="w-16 h-16 rounded-full bg-destructive/15 flex items-center justify-center">
          <AlertTriangle className="w-8 h-8 text-destructive" />
        </div>
        <div className="space-y-2">
          <FadeText as="h1" className="font-termina font-medium uppercase text-2xl sm:text-3xl text-foreground leading-[1.1]">
            Link Expired
          </FadeText>
          <FadeText as="p" className="text-sm sm:text-base text-muted-foreground/70 leading-relaxed">
            {freshLink === "recently_sent" ? (
              cooldownCopy()
            ) : freshLink === "sent" ? (
              <>This link has expired, so we just emailed a fresh one{freshLinkEmail ? <> to <span className="text-foreground/80 break-words">{freshLinkEmail}</span></> : null}. Open the newest email from us. Older ones stop working.</>
            ) : (
              "This password reset link has expired. Please request a new one from the login page."
            )}
          </FadeText>
        </div>
        <InAppBrowserNotice />
        {deadLinkActions()}
      </div>
    );
  }
  // Invalid / already used state
  if (formState === "invalid") {
    return (
      <div className="flex-1 flex flex-col items-center justify-center px-5 md:px-6 lg:px-8 text-center space-y-6 max-w-[38rem] mx-auto w-full animate-step-enter-right">
        <div className="w-16 h-16 rounded-full bg-destructive/15 flex items-center justify-center">
          <AlertTriangle className="w-8 h-8 text-destructive" />
        </div>
        <div className="space-y-2">
          <FadeText as="h1" className="font-termina font-medium uppercase text-2xl sm:text-3xl text-foreground leading-[1.1]">
            {freshLink === "none" ? "Invalid link" : freshLink === "recently_sent" ? "This link didn't work" : "Check your email"}
          </FadeText>
          <FadeText as="p" className="text-sm sm:text-base text-muted-foreground/70 leading-relaxed">
            {freshLink === "recently_sent" ? (
              cooldownCopy()
            ) : freshLink === "sent" ? (
              <>This link didn't work, so we just emailed you a fresh one{freshLinkEmail ? <> to <span className="text-foreground/80 break-words">{freshLinkEmail}</span></> : null}. Open the newest email from us. Older ones stop working.</>
            ) : (
              "This reset link is invalid or has already been used. Please request a new password reset."
            )}
          </FadeText>
        </div>
        <InAppBrowserNotice />
        {deadLinkActions()}
      </div>
    );
  }

  // Missing params state. The link itself may have been fine: social in-app
  // browsers routinely drop the handoff. Offer a self-service fresh link and
  // an "open in your real browser" nudge instead of a dead end.
  if (formState === "missing-params") {
    return (
      <div className="flex-1 flex flex-col items-center justify-center px-5 md:px-6 lg:px-8 text-center space-y-6 max-w-[38rem] mx-auto w-full animate-step-enter-right">
        <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center">
          <AlertTriangle className="w-8 h-8 text-muted-foreground" />
        </div>
        <div className="space-y-2">
          <FadeText as="h1" className="font-termina font-medium uppercase text-2xl sm:text-3xl text-foreground leading-[1.1]">
            Link Incomplete
          </FadeText>
          <FadeText as="p" className="text-sm sm:text-base text-muted-foreground/70 leading-relaxed">
            We couldn't read the reset link from your email. Enter your email below and we'll send a fresh one.
          </FadeText>
        </div>
        <InAppBrowserNotice />
        <ActivationRecovery defaultEmail={emailHint ?? getResetEmailHint() ?? ""} />
        <Button
          onClick={handleClose}
          variant="ghost"
          className="w-full h-button rounded-full text-foreground/60 hover:text-foreground hover:bg-transparent font-medium text-sm"
        >
          {isInIframe ? "Close" : "Go to Store"}
        </Button>
      </div>
    );
  }


  // Rate limited state
  if (formState === "rate-limited") {
    return (
      <div className="flex-1 flex flex-col items-center justify-center px-5 md:px-6 lg:px-8 text-center space-y-6 max-w-[38rem] mx-auto w-full animate-step-enter-right">
        <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center">
          <RefreshCw className="w-8 h-8 text-muted-foreground" />
        </div>
        <div className="space-y-2">
          <FadeText as="h1" className="font-termina font-medium uppercase text-2xl sm:text-3xl text-foreground leading-[1.1]">
            Too Many Attempts
          </FadeText>
          <FadeText as="p" className="text-sm sm:text-base text-muted-foreground/70 leading-relaxed">
            Please wait a moment before trying again.
          </FadeText>
        </div>
        <Button
          onClick={handleRetry}
          className="w-full h-button rounded-full bg-foreground text-background hover:bg-foreground/90 font-medium text-base"
        >
          Try Again
        </Button>
      </div>
    );
  }

  // Error state (network / unexpected)
  if (formState === "error" && serverError) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center px-5 md:px-6 lg:px-8 text-center space-y-6 max-w-[38rem] mx-auto w-full animate-step-enter-right">
        <div className="w-16 h-16 rounded-full bg-destructive/15 flex items-center justify-center">
          <AlertTriangle className="w-8 h-8 text-destructive" />
        </div>
        <div className="space-y-2">
          <FadeText as="h1" className="font-termina font-medium uppercase text-2xl sm:text-3xl text-foreground leading-[1.1]">
            Something Went Wrong
          </FadeText>
          <FadeText as="p" className="text-sm sm:text-base text-muted-foreground/70 leading-relaxed">
            {serverError}
          </FadeText>
        </div>
        <Button
          onClick={handleRetry}
          className="w-full h-button rounded-full bg-foreground text-background hover:bg-foreground/90 font-medium text-base"
        >
          <RefreshCw className="w-4 h-4 mr-2" />
          Try Again
        </Button>
      </div>
    );
  }

  // Form state (default)
  return (
    <form
      className="flex-1 flex flex-col items-center px-5 md:px-6 lg:px-8 pb-10 lg:pb-5 overflow-y-auto scrollbar-hide pt-2 animate-step-enter-right text-center space-y-[clamp(15px,4vh,30px)] max-w-[38rem] mx-auto w-full"
      onSubmit={onSubmit}
    >
      <div className="space-y-[6px]">
        <FadeText
          as="h1"
          className="font-termina font-medium uppercase text-2xl sm:text-3xl md:text-4xl text-foreground leading-[1.1] text-balance"
        >
          Reset Password
        </FadeText>
        <FadeText
          as="p"
          className="text-sm sm:text-base text-muted-foreground/70 leading-relaxed"
        >
          Choose your new password here, then tap Reset Password. You'll be signed in right after.
        </FadeText>
      </div>

      <div className="space-y-[clamp(12px,2.5vh,20px)] w-full">
        {/* iPhone and password managers save the new password against this
            email. Without it they keep the OLD saved password and autofill it
            on the next sign-in, which then fails right after a good reset. */}
        {freshLinkEmail && (
          <input
            type="email"
            name="username"
            autoComplete="username"
            value={freshLinkEmail}
            readOnly
            tabIndex={-1}
            aria-hidden="true"
            className="sr-only"
          />
        )}
        <TextInput
          name="password"
          type="password"
          autoComplete="new-password"
          placeholder="••••••••"
          register={register}
          error={errors.password}
          label={
            <span className="text-xs font-medium text-muted-foreground uppercase tracking-[0.1em] label-float transition-all duration-300 text-left block">
              New Password
            </span>
          }
          prefixIcon={
            <div className="absolute left-[15px] top-1/2 -translate-y-1/2 w-[35px] h-[35px] rounded-md bg-gradient-to-br from-muted to-muted/50 flex items-center justify-center transition-all duration-500 group-focus-within:from-foreground group-focus-within:to-foreground/80 group-focus-within:shadow-lg group-focus-within:shadow-foreground/10">
              <Lock className="w-[15px] h-[15px] text-muted-foreground group-focus-within:text-background transition-all duration-300 icon-haptic" />
            </div>
          }
          className="[&>div.input-glow]:input-ultra"
        />

        <TextInput
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          placeholder="••••••••"
          register={register}
          error={errors.confirmPassword}
          label={
            <span className="text-xs font-medium text-muted-foreground uppercase tracking-[0.1em] label-float transition-all duration-300 text-left block">
              Confirm Password
            </span>
          }
          prefixIcon={
            <div className="absolute left-[15px] top-1/2 -translate-y-1/2 w-[35px] h-[35px] rounded-md bg-gradient-to-br from-muted to-muted/50 flex items-center justify-center transition-all duration-500 group-focus-within:from-foreground group-focus-within:to-foreground/80 group-focus-within:shadow-lg group-focus-within:shadow-foreground/10">
              <Lock className="w-[15px] h-[15px] text-muted-foreground group-focus-within:text-background transition-all duration-300 icon-haptic" />
            </div>
          }
          className="[&>div.input-glow]:input-ultra"
        />

        {(passwordsMatch || showMismatch) && (
          <div
            className={`flex items-center justify-center gap-1.5 text-xs font-medium transition-all duration-300 -mt-1 ${
              passwordsMatch ? "text-success" : "text-destructive"
            }`}
            aria-live="polite"
          >
            {passwordsMatch ? (
              <>
                <Check className="w-3.5 h-3.5" />
                <span>Passwords match</span>
              </>
            ) : (
              <>
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>Passwords don't match</span>
              </>
            )}
          </div>
        )}

        <Button
          type="submit"
          disabled={isSubmitting}
          className="w-full h-button rounded-full bg-foreground text-background hover:bg-foreground/90 disabled:opacity-40 font-medium text-base"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              Resetting...
            </>
          ) : (
            "Reset Password"
          )}
        </Button>
      </div>

      <div className="flex items-center justify-center gap-2 sm:gap-3 mt-auto pt-[clamp(16px,3vh,64px)] pb-4">
        <a
          href="mailto:hello@dropdeadextensions.com"
          className="group flex items-center gap-1.5 sm:gap-2.5 px-2.5 sm:px-4 py-2 sm:py-2.5 rounded-lg sm:rounded-xl bg-transparent border border-foreground/10 hover:border-foreground/20 hover:bg-foreground/5 transition-all duration-300 cursor-pointer active:scale-95"
        >
          <span className="text-[10px] sm:text-xs font-medium text-foreground/80">Need help?</span>
          <ArrowUpRight className="w-3 h-3 text-foreground/40 group-hover:text-foreground/70 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all duration-300" />
        </a>
      </div>
    </form>
  );
}
