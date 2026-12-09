import { finishSigningIn, openMultipassUrl, requestMultipassUrl, submitStoreLogin } from "@/lib/store-sign-in";
import { getPasswordSource, observePasswordInput, type PasswordEvidence } from "@/lib/password-source";
import { recordSignInEvent } from "@/lib/sign-in-events";
import { ChangeEventHandler, useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Mail,
  MailCheck,
  Lock,
  Check,
  Headphones,
  Users,
  Loader2,
  AlertCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { FadeText } from "../FadeText";
import { useGlobalApp } from "@/contexts";
import { TextInput } from "@/components/TextInput";
import { useForm, UseFormRegister } from "react-hook-form";
import { LoginFormData, loginSchema } from "@/lib/validations/auth-schemas";
import { dirtyFieldOptions } from "../context";
import { zodResolver } from "@hookform/resolvers/zod";
import z from "zod";
import { useNavigate, useSearchParams } from "react-router";
import { FormUpdateData, useCustomerLogin } from "@/hooks/messages";
import { resolveSsoPresentation, isSafeReturnUrl } from "@/lib/sso-context";
import { checkCustomerGate } from "@/lib/customer-gate";
import { setResetEmailHint } from "@/lib/reset-email-hint";
import { clearResetPending, isResetPending, markResetRequested } from "@/lib/reset-pending";
import { takePendingLogin } from "@/lib/pending-login";
import { signInPausedMessage } from "@/lib/retry-after";
import { resolveParentOrigin } from "@/lib/parent-origin";
import { IframeMessageTypes } from "@/hooks/use-iframe-comm";
import { suggestEmailDomainFix } from "@/lib/validations/email-typos";

export type LoginErrorKind =
  | "no_account"
  | "wrong_password"
  | "unactivated"
  | "rate_limited"
  | "store_handoff"
  | "generic";

export type LoginErrorState = {
  kind: LoginErrorKind;
  message: string;
  /** Likely intended email when the domain looks mistyped. */
  suggestion?: string;
} | null;

type EmailEntry = PasswordEvidence & { prefilled?: boolean };

type UseSignInFormReturn = {
  onSubmit: (e?: React.BaseSyntheticEvent) => Promise<void>;
  register: UseFormRegister<z.Infer<typeof loginSchema>>;
  watch: ReturnType<typeof useForm<z.Infer<typeof loginSchema>>>["watch"];
  setValue: ReturnType<typeof useForm<z.Infer<typeof loginSchema>>>["setValue"];
  errors: ReturnType<typeof useForm<LoginFormData>>["formState"]["errors"];
  isSubmitting: boolean;
  isPasswordReset: boolean;
  resetRecentlySent: boolean;
  isLoginSuccessful: boolean;
  rememberMe: boolean;
  setRememberMe: React.Dispatch<React.SetStateAction<boolean>>;
  loginError: LoginErrorState;
  forgotPasswordError: LoginErrorState;
  switchToForgotPassword: () => void;
  sendAnotherResetLink: () => void;
  backToLogin: () => void;
  goToApply: () => void;
  precheckEmailExists: (email: string, entry?: EmailEntry) => void;
  isPrecheckingEmail: boolean;
  hasAttemptedSubmit: boolean;
  observePassword: React.FormEventHandler<HTMLInputElement>;
  observePasswordFocus: React.FocusEventHandler<HTMLInputElement>;
};

type SignInFormProps = {
  initialEmail?: string;
};

const INLINE_ACTION_CLASS =
  "inline-flex items-center gap-1 min-h-[45px] touch-manipulation text-foreground underline underline-offset-2 hover:no-underline font-medium";

const WRONG_PASSWORD_ERROR: LoginErrorState = {
  kind: "wrong_password",
  message: "Incorrect password. Please try again or reset your password.",
};
// Shown instead of WRONG_PASSWORD_ERROR when this browser asked for a reset
// link for the same email in the last hour.
const RESET_PENDING_WRONG_PASSWORD_ERROR: LoginErrorState = {
  kind: "wrong_password",
  message:
    "Incorrect password. If you just asked for a reset, your new password only starts working after you set it on the page our email link opens. That page may open in a different browser, like Chrome.",
};
const RATE_LIMITED_ERROR: LoginErrorState = {
  kind: "rate_limited",
  message: "Too many attempts. Please wait a moment before trying again.",
};
// Same sentence customer-login and multipass-login send for kind "unactivated".
const UNACTIVATED_ERROR: LoginErrorState = {
  kind: "unactivated",
  message: "Your account isn't activated yet. Request a setup link to set your password.",
};

function noAccountError(rawEmail: string): NonNullable<LoginErrorState> {
  const email = (rawEmail || "").trim().toLowerCase();
  return {
    kind: "no_account",
    message: `We couldn't find an account for ${email}. Check the spelling, or apply for access.`,
    suggestion: suggestEmailDomainFix(email) ?? undefined,
  };
}

function useSignInForm(props: SignInFormProps = {}): UseSignInFormReturn {
  const { initialEmail } = props;
  const { setEmail, ssoContext, isInIframe } = useGlobalApp();
  const navigate = useNavigate();
  const [isPasswordReset, setIsPasswordReset] = useState(false);
  const [resetRecentlySent, setResetRecentlySent] = useState(false);
  const [isLoginSuccessful, setIsLoginSuccessful] = useState(false);
  const [loginError, setLoginError] = useState<LoginErrorState>(null);
  const [forgotPasswordError, setForgotPasswordError] = useState<LoginErrorState>(null);
  // Tracks whether the user has actually clicked Log In since the last edit.
  // Drives the destructive button state - we only want to show "Login failed"
  // styling after a real submission attempt, not from background prechecks.
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);
  // `/login?forgot=1` (reset-link recovery, "already have an account" Reset
  // password) must paint the forgot view first, not slide in from login.
  const [searchParams] = useSearchParams();
  const forgotParam = searchParams.get("forgot") === "1";

  const { register, watch, setValue, getValues, formState, handleSubmit, setError, clearErrors, subscribe } =
    useForm<z.Infer<typeof loginSchema>>({
      mode: "onChange",
      defaultValues: {
        email: "",
        password: "",
        formType: forgotParam ? "forgot_password" : "login",
      },
      resolver: zodResolver(loginSchema),
    });
  const { errors } = formState;

  // Same-instance navigation to `/login?forgot=1` (theme NAVIGATE while
  // already on /login). Only acts when the param turns on, so an in-page
  // "Back to login" is never reverted.
  useEffect(() => {
    if (forgotParam) setValue("formType", "forgot_password");
  }, [forgotParam, setValue]);

  const [isSubmitting, setIsSubmitting] = useState(false);

  // Mid-SSO chokepoint: only gate logins that originated from a Circle/Syndicate
  // SSO redirect. Everything else (direct login, account management, etc.) is
  // unaffected - the gate predicate must be false in those cases.
  const isMidSso =
    !!ssoContext &&
    (ssoContext.source === "syndicate" || ssoContext.source === "circle") &&
    isSafeReturnUrl(ssoContext.returnUrl);

  // Classify a parent-supplied error message into a structured kind.
  // Shopify's customer login typically returns generic "Unidentified customer"
  // for both unknown email and wrong password. We pre-flight existence via
  // the customer-gate edge function, so by the time we get here the account
  // is known to exist (or the gate was degraded) - treat as wrong password.
  // `reason` (theme LOGIN_STATUS or customer-login `kind`) wins; the wording
  // checks below only run for older theme builds that send no reason.
  const classifyLoginError = useCallback((raw: string, reason?: string): LoginErrorState => {
    if (reason === "rejected") return WRONG_PASSWORD_ERROR;
    if (reason === "rate_limited") return RATE_LIMITED_ERROR;
    if (reason === "unactivated") return UNACTIVATED_ERROR;
    if (reason === "store_error" || reason === "network") {
      return { kind: "generic", message: raw || "Something went wrong. Please try again." };
    }
    const msg = (raw || "").toLowerCase();
    if (!msg) {
      return { kind: "generic", message: "Something went wrong. Please try again." };
    }
    if (msg.includes("rate") || msg.includes("too many") || msg.includes("429")) {
      return RATE_LIMITED_ERROR;
    }
    if (msg.includes("activate") || msg.includes("not activated") || msg.includes("inactive")) {
      return UNACTIVATED_ERROR;
    }
    if (
      msg.includes("unidentified") ||
      msg.includes("invalid") ||
      msg.includes("incorrect") ||
      msg.includes("password") ||
      msg.includes("credentials")
    ) {
      return WRONG_PASSWORD_ERROR;
    }
    return { kind: "generic", message: raw };
  }, []);

  // Watchdog: parent reports `success` after its login fetch resolves, but in
  // some cross-origin cookie scenarios the session cookie is silently dropped
  // (opaqueredirect / 3rd-party cookie). In that case CUSTOMER_DATA with
  // isLoggedIn:true never arrives. If the watchdog fires, treat it as a
  // failed login and surface "contact support" instead of a stale success.
  const successWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastCredsRef = useRef<{ email: string; password: string } | null>(null);
  const loginRetriedRef = useRef(false);
  const passwordEvidence = useRef<PasswordEvidence>({ source: "unknown", evidence: "unknown" });
  const attemptRef = useRef<{ attemptId: string; email: string; passwordSource: string; evidence: string } | null>(null);
  const observePassword: React.FormEventHandler<HTMLInputElement> = (e) => { passwordEvidence.current = observePasswordInput(passwordEvidence.current, e.nativeEvent as InputEvent); };
  const observePasswordFocus: React.FocusEventHandler<HTMLInputElement> = (e) => { passwordEvidence.current = getPasswordSource(passwordEvidence.current, e.currentTarget); };
  const loginRef = useRef<((c: { email: string; password: string }) => void) | null>(null);
  const clearSuccessWatchdog = useCallback(() => {
    if (successWatchdogRef.current) {
      clearTimeout(successWatchdogRef.current);
      successWatchdogRef.current = null;
    }
  }, []);
  useEffect(() => () => clearSuccessWatchdog(), [clearSuccessWatchdog]);

  const loginUpdate: (message: FormUpdateData) => void = useCallback(
    (message) => {
      if (message.status === "submitting") {
        setIsSubmitting(true);
      } else {
        setIsSubmitting(false);
      }

      if (attemptRef.current && message.status !== "submitting") {
        void recordSignInEvent({ ...attemptRef.current, outcome: message.status, code: "reason" in message ? message.reason : undefined });
      }
      if (message.status === "confirmed") {
        clearResetPending();
        clearSuccessWatchdog();
        setLoginError(null);
        setIsLoginSuccessful(true);
        setIsSubmitting(false);
        return;
      }

      if (message.status === "error") {
        clearSuccessWatchdog();
        setIsLoginSuccessful(false);
        const classified = classifyLoginError(message.message, message.reason);
        const creds = lastCredsRef.current;
        // The storefront answers "Invalid email or password" for ANY failed
        // login (throttling, bot checks, network), not only a wrong password.
        // Before telling someone their password is wrong, check it directly.
        const isChallenge = message.reason === "challenge";
        if (isInIframe && (isChallenge || classified?.kind === "wrong_password") && creds) {
          setIsSubmitting(true);
          void verifyPasswordWithStore(creds, isChallenge ? "parent_challenge" : "parent_rejected", attemptRef.current ?? {}).then((result) => {
            if (result === "valid") {
              // Password is correct but the background sign-in failed. Go
              // straight to Multipass (no retry, no extra tap).
              void finishSigningIn(creds.email, creds.password, attemptRef.current ?? {}).then((navigating) => {
                if (!navigating) { setIsSubmitting(false); setLoginError(RATE_LIMITED_ERROR); }
              });
              return;
            }
            setIsSubmitting(false);
            if (result === "unactivated") {
              setLoginError(UNACTIVATED_ERROR);
              return;
            }
            if (result === "throttled") {
              setLoginError({
                kind: "rate_limited",
                message: "Too many sign-in attempts. Please wait a minute and try again.",
              });
              return;
            }
            if (result === "error") {
              setLoginError({
                kind: "store_handoff",
                message: "We couldn't reach the store. Tap below to sign in on the store page.",
              });
              return;
            }
            setLoginError(classified);
          });
          return;
        }
        setLoginError(classified);
      }

      if (message.status === "success") {
        clearResetPending();
        setLoginError(null);
        setIsLoginSuccessful(true);
        clearSuccessWatchdog();

        // Auto-close the iframe after a brief delay so the user sees the
        // "Logged In!" success state. We don't wait for CUSTOMER_DATA - the
        // parent will reload in its logged-in state once we close. We also
        // re-flush USER_LOGIN as a safety net in case the parent's first
        // login attempt was dropped.
        if (isInIframe) {
          setTimeout(() => {
            try {
              const targetOrigin = resolveParentOrigin();
              if (!targetOrigin) {
                console.warn("[SignInForm] Parent origin not allowlisted; skipping postMessage");
                return;
              }
              const pending = takePendingLogin();
              if (pending) {
                window.parent.postMessage(
                  {
                    type: IframeMessageTypes.USER_LOGIN,
                    data: pending,
                    timestamp: new Date().toISOString(),
                  },
                  targetOrigin
                );
              }
              window.parent.postMessage(
                {
                  type: IframeMessageTypes.CLOSE_IFRAME,
                  data: { reason: "Login success", url: window.location.href },
                  timestamp: new Date().toISOString(),
                },
                targetOrigin
              );
            } catch (err) {
              console.error("[SignInForm] Failed to auto-close on login success:", err);
            }
          }, 900);
          return;
        }

        // Standalone fallback: keep watchdog so we surface a real failure if
        // CUSTOMER_DATA never arrives (shouldn't happen - useCustomerLogin
        // already navigates on the standalone path, but defensive).
        successWatchdogRef.current = setTimeout(() => {
          setIsLoginSuccessful(false);
          setIsSubmitting(false);
          setLoginError({
            kind: "generic",
            message:
              "Login failed. Please contact support at hello@dropdeadextensions.com.",
          });
        }, 3000);
      }
    },
    [classifyLoginError, clearSuccessWatchdog, isInIframe]
  );

  const forgotPasswordUpdate: (message: FormUpdateData) => void = useCallback(
    (message) => {
      if (message.status === "submitting") {
        setIsSubmitting(true);
      } else {
        setIsSubmitting(false);
      }

      if (message.status === "error") {
        const raw = (message.message || "").toLowerCase();
        if (raw.includes("rate") || raw.includes("too many") || raw.includes("429")) {
          setForgotPasswordError({
            kind: "rate_limited",
            message: "Too many requests. Please wait a moment before trying again.",
          });
        } else {
          setForgotPasswordError({
            kind: "generic",
            message: message.message || "Couldn't send reset email. Please try again.",
          });
        }
      }

      if (message.status === "success") {
        markResetRequested(getValues("email"));
        setForgotPasswordError(null);
        setResetRecentlySent(message.reason === "recently_sent");
        setIsPasswordReset(true);
      }
    },
    [getValues]
  );

  const { login, forgotPassword } = useCustomerLogin({
    loginUpdate,
    forgotPasswordUpdate,
  });
  loginRef.current = login;

  const email = watch("email");

  // Clear server errors when fields change. The "no_account" error is tied to
  // the email value specifically, so we only clear it when the email actually
  // changes (not when the user edits the password). Other server errors clear
  // on any edit.
  const lastClearedEmailRef = useRef<string>("");
  useEffect(() => {
    const unsubscribe = subscribe({
      formState: {
        values: true,
      },
      callback: ({ values, errors }) => {
        if (errors?.root?.form) {
          clearErrors("root.form");
        }

        // Any field edit clears the post-submit failed state so the button
        // reverts to its neutral look.
        setHasAttemptedSubmit(false);

        const nextEmail = (values?.email || "").trim().toLowerCase();
        if (nextEmail !== lastClearedEmailRef.current) {
          lastClearedEmailRef.current = nextEmail;
          // Clear "no account" guidance the moment the email value changes,
          // before the user submits or re-blurs.
          setLoginError((prev) => (prev?.kind === "no_account" ? null : prev));
          setForgotPasswordError((prev) => (prev?.kind === "no_account" ? null : prev));
        }
      },
    });

    return unsubscribe;
  }, [subscribe, clearErrors]);

  useEffect(() => {
    if (initialEmail) {
      setValue("email", initialEmail, dirtyFieldOptions);
      return;
    }
    // Prefill from a previously remembered email
    try {
      const remembered = localStorage.getItem("dde_remembered_email");
      if (remembered) {
        setValue("email", remembered, dirtyFieldOptions);
      }
    } catch {
      // localStorage may be unavailable (e.g. iframe partitioning) - silently ignore
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync email to global app context. Email is used for uploading files,
  // and shares the email between forms.
  useEffect(() => {
    setEmail(email || "");
  }, [email, setEmail]);

  const [rememberMe, setRememberMe] = useState<boolean>(() => {
    try {
      return !!localStorage.getItem("dde_remembered_email");
    } catch {
      return false;
    }
  });

  const onSubmit = handleSubmit(
    async (data: z.infer<typeof loginSchema>) => {
      // Reset prior structured errors
      setLoginError(null);
      setForgotPasswordError(null);
      setHasAttemptedSubmit(true);

      if (data.formType === "login") {
        const entry = getPasswordSource(passwordEvidence.current, document.getElementById("password") as HTMLInputElement | null);
        attemptRef.current = { attemptId: crypto.randomUUID(), email: data.email, passwordSource: entry.source, evidence: entry.evidence };
        void recordSignInEvent({ ...attemptRef.current, outcome: "started" });
        // Persist or clear remembered email based on checkbox
        try {
          if (rememberMe && data.email) {
            localStorage.setItem("dde_remembered_email", data.email);
          } else {
            localStorage.removeItem("dde_remembered_email");
          }
        } catch {
          // Ignore storage errors (private mode / partitioned iframe)
        }

        lastCredsRef.current = { email: data.email, password: data.password };
        loginRetriedRef.current = false;
        // Every sign-in goes through Multipass. multipass-login checks the
        // password once and mints the store link in the same call, so each
        // tap costs one store password check. The theme's background login
        // form is no longer used (it hit bot checks and never reported its
        // result). The customer gate runs alongside it so "no account" can be
        // told apart from "wrong password" (Shopify answers the same for
        // both). Fail-open: a degraded gate trusts the sign-in result.
        const creds = { email: data.email, password: data.password };
        const meta = attemptRef.current ?? {};
        setIsSubmitting(true);
        const [gate, multipass] = await Promise.all([
          checkCustomerGate(data.email),
          requestMultipassUrl(creds.email, creds.password, { ...meta, context: "sign_in" }),
        ]);

        if (multipass.kind !== "ok" && !gate.found && !gate.degraded) {
          setIsSubmitting(false);
          if (attemptRef.current) void recordSignInEvent({ ...attemptRef.current, outcome: "no_account" });
          setLoginError(noAccountError(data.email));
          return;
        }

        // Mid-SSO eligibility chokepoint (existing behavior).
        if (isMidSso && gate.found && !gate.eligible) {
          setIsSubmitting(false);
          navigate("/not-eligible", { replace: true });
          return;
        }

        if (multipass.kind === "ok" && openMultipassUrl(multipass.url)) {
          // The store page takes a second or two to load: show the success
          // state until it replaces this one.
          clearResetPending();
          setIsSubmitting(false);
          setIsLoginSuccessful(true);
          return;
        }
        if (multipass.kind !== "ok" && multipass.kind !== "unavailable") {
          setIsSubmitting(false);
          if (multipass.kind === "limited") {
            setLoginError(
              multipass.retryAfterSeconds
                ? { kind: "rate_limited", message: signInPausedMessage(multipass.retryAfterSeconds) }
                : RATE_LIMITED_ERROR
            );
          }
          else if (multipass.kind === "unactivated") setLoginError(UNACTIVATED_ERROR);
          else setLoginError(WRONG_PASSWORD_ERROR);
          return;
        }
        // Multipass could not answer, so the password is still unchecked:
        // check it, then use the store's own login page.
        const result = await verifyPasswordWithStore(creds, "", { ...meta, context: "sign_in" });
        if (result === "valid") {
          submitStoreLogin(creds.email, creds.password);
          return;
        }
        setIsSubmitting(false);
        if (result === "unactivated") setLoginError(UNACTIVATED_ERROR);
        else if (result === "throttled") setLoginError({ kind: "rate_limited", message: "Too many sign-in attempts. Please wait a minute and try again." });
        else if (result === "invalid") setLoginError(WRONG_PASSWORD_ERROR);
        else setLoginError({ kind: "store_handoff", message: "We couldn't reach the store. Tap below to sign in on the store page." });
      }
      if (data.formType === "forgot_password") {
        // Pre-flight: avoid sending a "reset email sent" message when the
        // account doesn't exist. Fail-open if gate is degraded.
        setIsSubmitting(true);
        const gate = await checkCustomerGate(data.email);
        if (!gate.found && !gate.degraded) {
          setIsSubmitting(false);
          setForgotPasswordError(noAccountError(data.email));
          return;
        }

        // Persist the typed email into sessionStorage so the reset page
        // (which boots fresh after the user clicks the email link) can
        // recover it when Shopify's customerResetByUrl returns a customer
        // object with email: null. See ResetPasswordForm fallback path.
        setResetEmailHint(data.email);

        forgotPassword({
          email: data.email,
        });
      }
    },
    (errors) => {
      console.log("invalid form", errors);
      setError("root.form", {
        type: "validation",
        message: "Please fix the errors above and try again.",
      });
    }
  );

  const switchToForgotPassword = useCallback(() => {
    setLoginError(null);
    setForgotPasswordError(null);
    setIsPasswordReset(false);
    setValue("formType", "forgot_password");
  }, [setValue]);

  const sendAnotherResetLink = useCallback(() => {
    setIsPasswordReset(false);
  }, []);

  const backToLogin = useCallback(() => {
    setIsPasswordReset(false);
    setForgotPasswordError(null);
    setValue("formType", "login");
  }, [setValue]);

  const goToApply = useCallback(() => {
    navigate("/auth");
  }, [navigate]);

  // Lightweight email pre-check on blur. Surfaces a "no account found" error
  // before the user submits, so they don't waste a round trip typing a wrong
  // password or filling in fields for an email that isn't registered. Cached
  // per-email and guarded against stale responses by a request token.
  const [isPrecheckingEmail, setIsPrecheckingEmail] = useState(false);
  const precheckCacheRef = useRef<Map<string, boolean>>(new Map());
  const precheckTokenRef = useRef(0);

  const precheckEmailExists = useCallback(
    (rawEmail: string, entry: EmailEntry = { source: "unknown", evidence: "unknown" }) => {
      const normalized = (rawEmail || "").trim().toLowerCase();
      // Skip empty / obviously invalid emails - let zod handle that path.
      if (!normalized || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
        return;
      }

      // Cached: synchronously apply, no network call.
      const cached = precheckCacheRef.current.get(normalized);
      if (cached !== undefined) {
        if (cached === false) {
          setLoginError(noAccountError(normalized));
          setForgotPasswordError(noAccountError(normalized));
        }
        return;
      }

      const token = ++precheckTokenRef.current;
      setIsPrecheckingEmail(true);
      checkCustomerGate(normalized)
        .then((gate) => {
          // Recorded once per email (the cache short-circuits repeats). For
          // this outcome passwordSource and evidence describe the email entry,
          // and code "prefilled" marks a remembered or handed-off email.
          if (!gate.found && !gate.degraded) {
            void recordSignInEvent({
              email: normalized,
              attemptId: crypto.randomUUID(),
              outcome: "no_account_precheck",
              code: entry.prefilled ? "prefilled" : undefined,
              passwordSource: entry.source,
              evidence: entry.evidence,
            });
          }
          // Stale response - a newer precheck has started or email changed.
          if (token !== precheckTokenRef.current) return;
          // Don't cache degraded results so we'll retry next time.
          if (!gate.degraded) {
            precheckCacheRef.current.set(normalized, gate.found);
          }
          if (!gate.found && !gate.degraded) {
            setLoginError(noAccountError(normalized));
            setForgotPasswordError(noAccountError(normalized));
          }
        })
        .catch(() => {
          // Fail-open: do nothing on errors, the submit path will retry.
        })
        .finally(() => {
          if (token === precheckTokenRef.current) {
            setIsPrecheckingEmail(false);
          }
        });
    },
    []
  );

  const shownLoginError =
    loginError === WRONG_PASSWORD_ERROR && isResetPending(email) ? RESET_PENDING_WRONG_PASSWORD_ERROR : loginError;

  return {
    observePassword,
    observePasswordFocus,
    register,
    watch,
    setValue,
    errors,
    onSubmit,
    isSubmitting,
    isPasswordReset,
    resetRecentlySent,
    isLoginSuccessful,
    rememberMe,
    setRememberMe,
    loginError: shownLoginError,
    forgotPasswordError,
    switchToForgotPassword,
    sendAnotherResetLink,
    backToLogin,
    goToApply,
    precheckEmailExists,
    isPrecheckingEmail,
    hasAttemptedSubmit,
  };
}

// Checks an email + password directly with the store (no cookies, no session
// change on the storefront). Returns true only when the password is correct.
async function verifyPasswordWithStore(
  creds: { email: string; password: string },
  diagnostic: string,
  metadata: Record<string, unknown> = {}
): Promise<"valid" | "invalid" | "unactivated" | "throttled" | "error"> {
  try {
    const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/customer-login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY}`,
      },
      body: JSON.stringify({ ...creds, diagnostic, ...metadata }),
    });
    const json = (await res.json().catch(() => null)) as { success?: boolean; kind?: string } | null;
    if (json?.success) return "valid";
    if (json?.kind === "unactivated") return "unactivated";
    if (res.status === 429 || json?.kind === "rate_limited") return "throttled";
    if (res.status === 401 || res.status === 403) return "invalid";
    return "error";
  } catch {
    return "error";
  }
}

export const SignInForm = () => {
  const navigate = useNavigate();
  const { email, ssoContext } = useGlobalApp();
  const ssoPresentation = resolveSsoPresentation(ssoContext);
  const {
    observePassword,
    observePasswordFocus,
    register,
    watch,
    setValue,
    errors,
    onSubmit,
    isSubmitting,
    isPasswordReset,
    resetRecentlySent,
    isLoginSuccessful,
    rememberMe,
    setRememberMe,
    loginError,
    forgotPasswordError,
    switchToForgotPassword,
    sendAnotherResetLink,
    backToLogin,
    goToApply,
    precheckEmailExists,
    hasAttemptedSubmit,
  } = useSignInForm({
    initialEmail: email,
  });

  // Run a one-shot precheck once on mount when an initial email is present
  // (e.g. remembered email or hand-off from another form).
  useEffect(() => {
    if (email) {
      precheckEmailExists(email, { source: "unknown", evidence: "unknown", prefilled: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const emailEvidence = useRef<PasswordEvidence>({ source: "unknown", evidence: "unknown" });

  useEffect(() => {
    register("formType");
  }, [register]);

  const showForgotPassword = watch("formType") === "forgot_password";
  const onEmailChange: ChangeEventHandler<HTMLInputElement> = useCallback(
    (e) => {
      // Handle email change
      emailEvidence.current = observePasswordInput(emailEvidence.current, e.nativeEvent as InputEvent);
      setValue("email", e.target.value, { ...dirtyFieldOptions, shouldValidate: false });
    },
    [setValue]
  );

  const onEmailBlur: ChangeEventHandler<HTMLInputElement> = useCallback(
    (e) => {
      setValue("email", e.target.value, dirtyFieldOptions);
      precheckEmailExists(e.target.value, getPasswordSource(emailEvidence.current, e.target));
    },
    [setValue, precheckEmailExists]
  );

  const applySuggestedEmail = useCallback(
    (suggestion: string) => {
      setValue("email", suggestion, dirtyFieldOptions);
      emailEvidence.current = { source: "unknown", evidence: "unknown" };
      precheckEmailExists(suggestion);
    },
    [setValue, precheckEmailExists]
  );

  if (showForgotPassword && isPasswordReset) {
    const sentTo = (watch("email") || "").trim();
    return (
      <div
        key="reset-sent"
        className="flex-1 flex flex-col items-center px-5 md:px-6 lg:px-8 pb-10 lg:pb-5 overflow-y-auto scrollbar-hide pt-2 animate-step-enter-right text-center space-y-[clamp(15px,4vh,30px)] max-w-[38rem] mx-auto w-full"
        role="status"
        aria-live="polite"
      >
        <div className="w-14 h-14 rounded-full bg-status-green/10 border border-status-green/30 flex items-center justify-center">
          <MailCheck className="w-6 h-6 text-status-green" aria-hidden="true" />
        </div>

        <div className="space-y-[6px]">
          <FadeText
            as="h1"
            className="font-termina font-medium uppercase text-2xl sm:text-3xl md:text-4xl text-foreground leading-[1.1] text-balance"
          >
            Check your email
          </FadeText>
          <p className="text-sm sm:text-base text-muted-foreground/70 leading-relaxed text-balance">
            {resetRecentlySent ? "We already sent a reset link to" : "We sent a reset link to"}
            {sentTo ? (
              <>
                {" "}
                <span className="font-medium text-foreground break-all">{sentTo}</span>
              </>
            ) : (
              " your email"
            )}
            {resetRecentlySent ? " a few minutes ago." : "."}
          </p>
        </div>

        <ul className="w-full text-left text-sm text-muted-foreground space-y-2 py-3 px-4 rounded-form bg-muted/50 border border-border">
          <li>
            Open the newest email from us and tap the link. Choose your new password on the page it opens, even if it
            opens in a different browser like Chrome.
          </li>
          <li>Each link works only once, so links in older emails won't work.</li>
          <li>Not there? Check your spam or junk folder.</li>
        </ul>

        <div className="w-full space-y-2">
          <Button
            type="button"
            onClick={backToLogin}
            className="w-full h-button rounded-full bg-foreground text-background hover:bg-foreground/90 font-medium text-base"
          >
            <ArrowLeft className="w-4 h-4 mr-2" />
            Back to login
          </Button>
          <button
            type="button"
            onClick={sendAnotherResetLink}
            className="w-full min-h-[45px] touch-manipulation text-sm text-muted-foreground hover:text-foreground transition-colors"
          >
            Nothing after 10 minutes?{" "}
            <span className="underline underline-offset-2 font-medium text-foreground">Send another link</span>
          </button>
        </div>
      </div>
    );
  }

  if (showForgotPassword) {
    return (
      <form
        key="forgot-password"
        className="flex-1 flex flex-col items-center px-5 md:px-6 lg:px-8 pb-10 lg:pb-5 overflow-y-auto scrollbar-hide pt-2 animate-step-enter-right text-center space-y-[clamp(15px,4vh,30px)] max-w-[38rem] mx-auto w-full"
        onSubmit={onSubmit}
      >
        <div className="space-y-[6px]">
          <FadeText
            as="h1"
            className="font-termina font-medium uppercase text-2xl sm:text-3xl md:text-4xl text-foreground leading-[1.1] text-balance"
          >
            Reset password
          </FadeText>
          <FadeText
            as="p"
            className="text-sm sm:text-base text-muted-foreground/70 leading-relaxed"
          >
            Enter your email and we'll send you a reset link
          </FadeText>
        </div>

        <div className="space-y-[clamp(12px,2.5vh,20px)] w-full">
          <TextInput
            name="email"
            type="email"
            placeholder="you@example.com"
            onChange={onEmailChange}
            onBlur={onEmailBlur}
            value={watch("email")}
            error={errors.email}
            autoComplete="username"
            label={
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-[0.1em] label-float transition-all duration-300 group-focus-within:text-foreground text-left block">
                Email address
              </span>
            }
            prefixIcon={
              <div className="absolute left-[15px] top-1/2 -translate-y-1/2 w-[35px] h-[35px] rounded-md bg-muted flex items-center justify-center transition-all duration-300 group-focus-within:bg-foreground/10">
                <Mail className="w-[15px] h-[15px] text-muted-foreground group-focus-within:text-foreground transition-all duration-300 icon-haptic" />
              </div>
            }
            className="[&>div.input-glow]:input-ultra"
          />

          {forgotPasswordError && (
            <div className="text-destructive text-sm text-left py-2.5 px-3 rounded-form bg-destructive/10 border border-destructive/20 w-full flex items-start gap-2">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <div className="flex-1">
                <p>{forgotPasswordError.message}</p>
                {forgotPasswordError.suggestion && (
                  <button
                    type="button"
                    onClick={() => applySuggestedEmail(forgotPasswordError.suggestion!)}
                    className="mt-1 mr-3 inline-flex items-center gap-1 text-foreground underline underline-offset-2 hover:no-underline font-medium"
                  >
                    Use {forgotPasswordError.suggestion}
                  </button>
                )}
                {forgotPasswordError.kind === "no_account" && (
                  <button
                    type="button"
                    onClick={goToApply}
                    className="mt-1 inline-flex items-center gap-1 text-foreground underline underline-offset-2 hover:no-underline font-medium"
                  >
                    Apply for access
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}
          {errors?.root?.form?.message && !forgotPasswordError && (
            <div className="text-destructive text-sm text-left py-2 px-3 rounded-form bg-destructive/10 border border-destructive/20 w-full">
              {errors.root.form.message}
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
                Sending...
              </>
            ) : (
              "Send reset link"
            )}
          </Button>
        </div>

        <button
          type="button"
          onClick={() => setValue("formType", "login")}
          className="flex items-center justify-center gap-2 w-full min-h-[45px] touch-manipulation text-sm text-muted-foreground hover:text-foreground transition-colors pt-2 group"
        >
          <ArrowLeft className="w-4 h-4 transition-transform duration-300 group-hover:-translate-x-1" />
          Back to login
        </button>
      </form>
    );
  }

  return (
    <div className="max-w-[38rem] mx-auto w-full">
      <form
        key="sign-in"
        className="flex-1 flex flex-col items-center px-5 md:px-[30px] lg:px-[40px] pb-10 lg:pb-[clamp(5px,1vh,20px)] overflow-y-auto scrollbar-hide pt-[30px] md:pt-[10px] animate-step-enter-left text-center space-y-[clamp(10px,2.5vh,30px)]"
        onSubmit={onSubmit}
      >
        <div className="space-y-[5px] pt-[5px]" data-sso-headline-container>
          <FadeText
            as="h1"
            className="font-termina font-medium uppercase text-2xl sm:text-3xl md:text-4xl text-foreground leading-[1.25] text-balance py-[5px]"
            data-sso-headline
          >
            {ssoPresentation?.tagline ?? "Welcome back"}
          </FadeText>
          <FadeText
            as="p"
            className="text-sm sm:text-base text-muted-foreground/70 leading-relaxed"
          >
            {ssoPresentation
              ? "Sign in with your pro account to continue"
              : "Login to access your pro account"}
          </FadeText>
        </div>

        <div className="space-y-[clamp(12px,2.5vh,20px)] animate-stagger-3 w-full">
          <TextInput
            name="email"
            type="email"
            placeholder="you@example.com"
            error={errors.email}
            onChange={onEmailChange}
            onBlur={onEmailBlur}
            value={watch("email")}
            autoComplete="username"
            label={
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-[0.1em] label-float transition-all duration-300 group-focus-within:text-foreground text-left block">
                Email address
              </span>
            }
            prefixIcon={
              <div className="absolute left-[15px] top-1/2 -translate-y-1/2 w-[35px] h-[35px] rounded-md bg-muted flex items-center justify-center transition-all duration-300 group-focus-within:bg-foreground/10">
                <Mail className="w-[15px] h-[15px] text-muted-foreground group-focus-within:text-foreground transition-all duration-300 icon-haptic" />
              </div>
            }
            className="[&>div.input-glow]:input-ultra"
          />

          <TextInput
            name="password"
            type="password"
            placeholder="••••••••"
            autoComplete="current-password"
            onInput={observePassword}
            onFocus={observePasswordFocus}
            register={register}
            error={errors.password}
            label={
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-[0.1em] label-float transition-all duration-300 text-left block">
                Password
              </span>
            }
            prefixIcon={
              <div className="absolute left-[15px] top-1/2 -translate-y-1/2 w-[35px] h-[35px] rounded-md bg-muted flex items-center justify-center transition-all duration-300 group-focus-within:bg-foreground/10">
                <Lock className="w-[15px] h-[15px] text-muted-foreground group-focus-within:text-foreground transition-all duration-300 icon-haptic" />
              </div>
            }
            className="[&>div.input-glow]:input-ultra"
          />

          <div className="flex items-center justify-between gap-3 flex-nowrap">
            <div className="flex items-center gap-2 text-xs sm:text-sm text-muted-foreground min-w-0">
              <Lock className="w-[13px] h-[13px] shrink-0" aria-hidden="true" />
              <span className="whitespace-nowrap">
                <span className="sm:hidden">Secure &amp; private</span>
                <span className="hidden sm:inline">Secure, we never share your information</span>
              </span>
            </div>

            <button
              onClick={switchToForgotPassword}
              type="button"
              className="group inline-flex items-center gap-[5px] text-xs sm:text-sm text-muted-foreground hover:text-foreground transition-all duration-300 whitespace-nowrap shrink-0"
            >
              <span className="relative">
                Forgot password?
                <span className="absolute left-0 bottom-0 w-0 h-px bg-foreground transition-all duration-300 group-hover:w-full" />
              </span>
              <ArrowUpRight className="w-[15px] h-[15px] opacity-0 -translate-x-1 -translate-y-0.5 group-hover:opacity-100 group-hover:translate-x-0 group-hover:translate-y-0 transition-all duration-300" />
            </button>
          </div>
        </div>

        {loginError && (
          <div
            className={`text-sm text-left py-2.5 px-3 rounded-form w-full flex items-start gap-2 ${
              loginError.kind === "store_handoff"
                ? "text-foreground bg-muted/60 border border-border"
                : "text-destructive bg-destructive/10 border border-destructive/20"
            }`}
            role="alert"
            aria-live="polite"
          >
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <div className="flex-1 space-y-1">
              <p>{loginError.message}</p>
              {loginError.suggestion && (
                <button type="button" onClick={() => applySuggestedEmail(loginError.suggestion!)} className={`${INLINE_ACTION_CLASS} mr-3`}>
                  Use {loginError.suggestion}
                </button>
              )}
              {loginError.kind === "no_account" && (
                <button type="button" onClick={goToApply} className={INLINE_ACTION_CLASS}>
                  Apply for access
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              )}
              {(loginError.kind === "wrong_password" || loginError.kind === "rate_limited") && (
                <button type="button" onClick={switchToForgotPassword} className={INLINE_ACTION_CLASS}>
                  Reset your password
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              )}
              {loginError.kind === "store_handoff" && (
                <button
                  type="button"
                  onClick={() => void finishSigningIn(watch("email"), watch("password"))}
                  className={INLINE_ACTION_CLASS}
                >
                  Finish signing in
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              )}
              {loginError.kind === "unactivated" && (
                <button type="button" onClick={switchToForgotPassword} className={INLINE_ACTION_CLASS}>
                  Email me a setup link
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        )}
        {errors?.root?.form?.message && !loginError && (
          <div className="text-destructive text-sm text-left py-2 px-3 rounded-form bg-destructive/10 border border-destructive/20 w-full">
            {errors.root.form.message}
          </div>
        )}

        <Button
          type="submit"
          disabled={isSubmitting || isLoginSuccessful}
          className={`w-full h-button rounded-full font-medium text-base py-3 transition-colors ${
            isLoginSuccessful
              ? "bg-success text-success-foreground hover:bg-success/90 disabled:opacity-100"
            : hasAttemptedSubmit && loginError && loginError.kind !== "store_handoff"
                ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                : "bg-foreground text-background hover:bg-foreground/90 disabled:opacity-40"
          }`}
        >
          {isLoginSuccessful ? (
            <>
              <Check className="w-4 h-4 mr-2" />
              Logged In!
            </>
          ) : isSubmitting ? (
            <>
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            </>
          ) : hasAttemptedSubmit && loginError && loginError.kind !== "store_handoff" ? (
            <>
              <AlertCircle className="w-4 h-4 mr-2" />
              {loginError.kind === "rate_limited" ? "Sign-in paused" : "Login failed"}
            </>
          ) : (
            "Log In"
          )}
        </Button>

        {/* Divider */}
        <div className="w-full flex items-center gap-4 my-[clamp(8px,1.5vh,24px)]">
          <div className="flex-1 h-px bg-gradient-to-r from-transparent via-border to-transparent" />
          <span className="text-xs text-muted-foreground/50 uppercase tracking-wider">or</span>
          <div className="flex-1 h-px bg-gradient-to-r from-transparent via-border to-transparent" />
        </div>

        <div className="text-center">
          <p className="text-sm sm:text-base text-muted-foreground leading-relaxed mb-3 font-medium">
            Don't have an account?
          </p>
          <Button
            onClick={() => navigate("/auth")}
            variant="outline"
            className="px-8 w-full h-button rounded-full bg-transparent border-2 border-foreground/20 text-foreground hover:bg-foreground/5 hover:border-foreground/30 font-medium text-base group"
          >
            Apply for Access
            <ArrowUpRight className="w-4 h-4 ml-2 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
          </Button>
        </div>
      </form>

      <div className="flex items-center justify-center gap-2 sm:gap-3 mt-auto pt-[clamp(16px,3vh,64px)] pb-4 animate-stagger-4">
        <a
          href="https://dropdeadextensions.com/pages/contact"
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => navigator.vibrate?.(10)}
          className="group flex items-center gap-1.5 sm:gap-2.5 px-2.5 sm:px-4 py-2 sm:py-2.5 rounded-lg sm:rounded-xl bg-transparent border border-foreground/10 hover:border-foreground/20 hover:bg-foreground/5 transition-all duration-300 cursor-pointer active:scale-95"
        >
          <div className="w-5 h-5 sm:w-6 sm:h-6 rounded-md bg-foreground/10 flex items-center justify-center group-hover:scale-110 transition-transform duration-300">
            <Headphones className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-foreground/70" />
          </div>
          <span className="text-[10px] sm:text-xs font-medium text-foreground/80">Support</span>
          <ArrowUpRight className="w-3 h-3 text-foreground/40 group-hover:text-foreground/70 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all duration-300" />
        </a>
        <a
          href="https://dropdeadextensions.com/pages/syndicate"
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => navigator.vibrate?.(10)}
          className="group flex items-center gap-1.5 sm:gap-2.5 px-2.5 sm:px-4 py-2 sm:py-2.5 rounded-lg sm:rounded-xl bg-transparent border border-foreground/10 hover:border-foreground/20 hover:bg-foreground/5 transition-all duration-300 cursor-pointer active:scale-95"
        >
          <div className="w-5 h-5 sm:w-6 sm:h-6 rounded-md bg-foreground/10 flex items-center justify-center group-hover:scale-110 transition-transform duration-300">
            <Users className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-foreground/70" />
          </div>
          <span className="text-[10px] sm:text-xs font-medium text-foreground/80">Community</span>
          <ArrowUpRight className="w-3 h-3 text-foreground/40 group-hover:text-foreground/70 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all duration-300" />
        </a>
      </div>
    </div>
  );
};
