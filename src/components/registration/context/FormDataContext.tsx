import {
  createContext,
  useContext,
  ReactNode,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AllRegistrationFormData,
  defaultValues,
  RegistrationFormData,
  registrationSchema,
  ValidFieldNames,
} from "@/lib/validations/auth-schemas";
import { countries } from "@/data/locations";
import { countryCodes } from "@/data/country-codes";
import { welcomeOfferKind } from "@/data/welcome-offer";
import { zodResolver } from "@hookform/resolvers/zod";
import { Control, FormState, useForm, UseFormRegister } from "react-hook-form";
import { atomWithStorage, createJSONStorage } from "jotai/utils";
import { useAtom } from "jotai/react";
import z from "zod";
import { useApiClient } from "@/hooks/use-api-client";
import { supabase } from "@/integrations/supabase/client";
import { readHoneypotValue, readFormStartedAt, readFormElapsedMs } from "@/components/registration/HoneypotField";
import { customerAtom } from "@/contexts/store";
import { saveStoredSession } from "@/lib/standalone-session";
import {
  clearStandbyMultipass,
  promoteStandbyMultipass,
  setPendingLogin,
  setPendingMultipass,
  setStandbyMultipass,
} from "@/lib/pending-login";
import { multipassReturnPath } from "@/lib/store-sign-in";
import { recordSignInEvent } from "@/lib/sign-in-events";
import { useGlobalApp } from "@/contexts";
import { IframeMessageTypes } from "@/hooks/use-iframe-comm";
import { FIELD_DISPLAY_NAMES } from "@/data/step-order";
import { readAuGeoToken } from "@/hooks/useAuGeoVerification";
import { getMetaContext } from "@/lib/meta-tracking";
import { getAttributionContext } from "@/lib/attribution";
// fetchWelcomeOfferEnabled is no longer called from the client - welcome-offer
// minting moved server-side into the create-customer edge function.



export type ValidationStatus = "complete" | "in-progress" | "error";
export type EmailConflict = { email: string; message: string } | null;

export type FormDataContextType = {
  register: UseFormRegister<RegistrationFormData>;
  control: Control<RegistrationFormData>;
  watch: ReturnType<typeof useForm<RegistrationFormData>>["watch"];
  reset: ReturnType<typeof useForm<RegistrationFormData>>["reset"];
  setError: ReturnType<typeof useForm<RegistrationFormData>>["setError"];
  clearErrors: ReturnType<typeof useForm<RegistrationFormData>>["clearErrors"];
  setFocus: ReturnType<typeof useForm<RegistrationFormData>>["setFocus"];
  submitForm: (e?: React.BaseSyntheticEvent) => Promise<void>;
  setValue: ReturnType<typeof useForm<RegistrationFormData>>["setValue"];
  formState: ReturnType<typeof useForm<RegistrationFormData>>["formState"];
  subscribe: ReturnType<typeof useForm<RegistrationFormData>>["subscribe"];
  getValidationStatus: (fields: ValidFieldNames | ValidFieldNames[]) => ValidationStatus;
  errors: ReturnType<typeof useForm<AllRegistrationFormData>>["formState"]["errors"];
  dirtyFields: ReturnType<typeof useForm<RegistrationFormData>>["formState"]["dirtyFields"];
  isFormValid: boolean;
  fullErrors: ReturnType<typeof z.treeifyError<RegistrationFormData>>;
  isSubmitted: boolean;
  isSubmitSuccessful: boolean;
  isSubmitting: boolean;
  errorActions: Array<{ type: string; label: string; url?: string }>;
  submitErrorMessage: string | null;
  submitFailureCount: number;
  serverErrorField: { field: ValidFieldNames; bump: number } | null;
  emailConflict: EmailConflict;
  setEmailConflict: (conflict: EmailConflict) => void;
  setSubmitError: (
    input:
      | {
          message: string;
          actions?: Array<{ type: string; label: string; url?: string }>;
        }
      | null
  ) => void;
  discountCode: string | null;
  discountExpiry: string | null;
  // True once the create-customer response has been read, with or without a
  // welcome code, so the success screen can tell "still loading" from "none".
  welcomeOfferSettled: boolean;
  // The server refused a code for this customer (Method 50 holders).
  welcomeOfferIneligible: boolean;
  // Their unused METHOD50 code from the theme's guest popup, if any.
  guestOffer: { code: string; endsAt: string | null } | null;
};

type FormStateWithValues = Partial<FormState<RegistrationFormData>> & {
  values: Partial<RegistrationFormData>;
};

export const dirtyFieldOptions = {
  shouldDirty: true,
  shouldTouch: true,
  shouldValidate: true,
};

// Create the context
const FormDataContext = createContext<FormDataContextType | null>(null);

// Storage
// Moved from sessionStorage → localStorage so users returning via a Klaviyo
// abandoned-form email actually resume their progress. sessionStorage is
// per-tab, which meant any new tab/window/device started from scratch even
// though we'd been tracking them as a "lead". One-time migration below
// copies any in-flight session value into localStorage on first load.
const storage = createJSONStorage<Partial<RegistrationFormData>>(() => localStorage);
const FORM_STORAGE_KEY = "_registration_form_v2";
try {
  if (typeof window !== "undefined" && !localStorage.getItem(FORM_STORAGE_KEY)) {
    const legacy = sessionStorage.getItem(FORM_STORAGE_KEY);
    if (legacy) {
      localStorage.setItem(FORM_STORAGE_KEY, legacy);
      sessionStorage.removeItem(FORM_STORAGE_KEY);
    }
  }
} catch {
  /* storage unavailable (private mode, quota) - ignore */
}
const formAtom = atomWithStorage(FORM_STORAGE_KEY, defaultValues, storage, {
  getOnInit: true,
});

type FormDataProviderProps = {
  children: ReactNode;
  initialValues?: Partial<RegistrationFormData>;
};

// Provider component
export function FormDataProvider({
  children,
  initialValues,
}: FormDataProviderProps) {
  const [storedForm, setStoredForm] = useAtom(formAtom);
  const { apiCall } = useApiClient();
  const { isInIframe, sendMessage, subscribeToType } = useGlobalApp();
  const [, setCustomer] = useAtom(customerAtom);
  const [errorActions, setErrorActions] = useState<
    Array<{ type: string; label: string; url?: string }>
  >([]);
  const [submitErrorMessage, setSubmitErrorMessage] = useState<string | null>(null);
  // How many account-creation attempts have failed. Bumped in the real-submit
  // failure branch (see submitForm) and never reset, so the password screen
  // can escalate to "contact us" after the applicant has retried a couple of
  // times on their own. The error message itself is cleared between attempts
  // (the footer does that before entering the review screen), which is why
  // this lives on its own rather than being derived from the message.
  const [submitFailureCount, setSubmitFailureCount] = useState(0);

  const reportSubmitErrorMessage = useCallback((message: string | null) => {
    setSubmitErrorMessage(message);
  }, []);
  // Tracks the first field returned by a server-side validation error so
  // FormContext can auto-navigate to the step that owns it. Bumped on every
  // failed submit (even when the field repeats) via a monotonic counter.
  const [serverErrorField, setServerErrorField] = useState<{
    field: ValidFieldNames;
    bump: number;
  } | null>(null);
  const [emailConflict, setEmailConflict] = useState<EmailConflict>(null);
  const lastSubscribedValuesSignature = useRef<string | null>(null);
  const [discountCode, setDiscountCode] = useState<string | null>(null);
  const [discountExpiry, setDiscountExpiry] = useState<string | null>(null);
  const [welcomeOfferSettled, setWelcomeOfferSettled] = useState(false);
  const [welcomeOfferIneligible, setWelcomeOfferIneligible] = useState(false);
  const [guestOffer, setGuestOffer] = useState<{ code: string; endsAt: string | null } | null>(null);

  const {
    register,
    handleSubmit,
    reset: hookFormReset,
    setValue,
    watch,
    formState,
    subscribe,
    control,
    setError,
    setFocus,
    clearErrors,
  } = useForm<RegistrationFormData>({
    mode: "onChange",
    resolver: zodResolver(registrationSchema),
    defaultValues,
  });

  const { errors, dirtyFields, isSubmitted, isSubmitSuccessful, isSubmitting } = formState;

  const submitForm = handleSubmit(
    async (values) => {
      console.log("submit values:", values);

      // AU guard: block submit if the applicant claims Australia but hasn't
      // been geo-verified. Prevents a wasted round-trip and shows the user
      // an actionable inline error on the summary step.
      const isAu =
        ((values as { countryCode?: string }).countryCode || "").toUpperCase() === "AU";
      const submitterEmail = (values as { email?: string }).email;
      const auToken = isAu && submitterEmail ? readAuGeoToken(submitterEmail) : null;
      if (isAu && !auToken) {
        reportSubmitErrorMessage(
          "We couldn't verify you're located in Australia. Please allow location access on the summary step, or disable any VPN and refresh."
        );
        return;
      }



      const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/create-customer`;
      const result = await apiCall(
        url,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            action: "CREATE_CUSTOMER",
            data: values,
            honeypot: readHoneypotValue(),
            formStartedAt: readFormStartedAt(),
            formElapsedMs: readFormElapsedMs(),
            // Meta ads attribution: forwarded click ids plus the shared event
            // id so the server-side CompleteRegistration event dedupes with
            // the theme's browser Pixel event.
            meta: getMetaContext(),
            // Campaign attribution (utm_*, click ids, landing page) so the
            // server can label the signup's acquisition channel.
            attribution: getAttributionContext(),
            // Landing page for the Multipass sign-in links create-customer mints.
            returnTo: multipassReturnPath(),

            auGeoToken:
              ((values as { countryCode?: string }).countryCode || "").toUpperCase() === "AU" &&
              (values as { email?: string }).email
                ? readAuGeoToken((values as { email: string }).email)
                : undefined,
          }),
        },
        "Account created successfully!"
      );

      if (result.success === false) {
        console.log("set error");
        setErrorActions(result.actions || []);
        // One more creation attempt burned, whether the server rejected the
        // payload or threw. Counted here (not in reportSubmitErrorMessage) so
        // pre-flight conflicts and validation blocks don't inflate it.
        setSubmitFailureCount((prev) => prev + 1);

        // Server returns Zod errors as "fieldPath: message" strings (see
        // create-customer index.ts). Parse them back into per-field errors
        // so the user sees the problem inline on the right step instead of
        // a generic "Invalid input: expected string, received null" toast.
        const rawMsg = result.error || "";
        const lines = rawMsg
          .split("\n")
          .map((l) => l.replace(/^\s*\d+\.\s*/, "").trim())
          .filter(Boolean);
        const fieldErrors: Array<{ field: string; message: string }> = [];
        for (const line of lines) {
          const m = line.match(/^([a-zA-Z][a-zA-Z0-9_.]*?):\s*(.+)$/);
          if (m) fieldErrors.push({ field: m[1], message: m[2] });
        }

        // The store refused the password itself. Empty both fields before
        // setting any error: setValue notifies the subscriber that clears
        // root.form and the banner, and an empty field stops the refused
        // password from being resent.
        const isLonePasswordError = fieldErrors.length === 1 && fieldErrors[0].field === "password";
        if (isLonePasswordError) {
          setValue("password", "", { shouldValidate: false });
          setValue("confirmPassword", "", { shouldValidate: false });
        }

        if (fieldErrors.length > 0) {
          for (const { field, message } of fieldErrors) {
            // Strip array indexes ("licenseProofFiles.0" → "licenseProofFiles")
            const top = field.split(".")[0] as ValidFieldNames;
            try {
              setError(top, { type: "server", message });
            } catch {
              /* unknown field - fall through to root error */
            }
          }
          const friendlyList = fieldErrors
            .map(({ field, message }) => {
              const top = field.split(".")[0] as ValidFieldNames;
              const display = FIELD_DISPLAY_NAMES[top] ?? top;
              return `${display}: ${message}`;
            })
            .join("\n");
          reportSubmitErrorMessage(
            isLonePasswordError
              ? fieldErrors[0].message
              : `Some required information is missing or invalid:\n${friendlyList}`
          );
          // Signal FormContext to navigate to the first offending field.
          const firstTop = fieldErrors[0].field.split(".")[0] as ValidFieldNames;
          setServerErrorField((prev) => ({
            field: firstTop,
            bump: (prev?.bump ?? 0) + 1,
          }));
        } else {
          reportSubmitErrorMessage(result.error);
        }

        // Map server-side phone errors back to the phone field so the user
        // sees the error inline on the Contact step (not just a root toast).
        const errText = rawMsg.toLowerCase();
        const isPhoneInvalid =
          result.statusCode === 400 && errText.includes("valid phone number");
        const isPhoneInUse =
          result.statusCode === 409 && errText.includes("phone number is already linked");
        if (isPhoneInvalid || isPhoneInUse) {
          setError("phoneNumber", {
            type: "server",
            message: result.error,
          });
        }
        // Resubmitting can't fix an invalid number, so take the applicant
        // back to the phone field instead of leaving them on "Try again".
        if (isPhoneInvalid) {
          setServerErrorField((prev) => ({
            field: "phoneNumber" as ValidFieldNames,
            bump: (prev?.bump ?? 0) + 1,
          }));
        }
        setError("root.form", {
          type: "server",
          message: result.error,
        });

        // Ping ops on real submit failures (5xx / network) - skip validation
        // errors the user can fix themselves.
        const isServerFailure =
          !result.statusCode || result.statusCode >= 500 || result.statusCode === 0;
        if (isServerFailure) {
          try {
            void supabase.functions.invoke("notify-error", {
              body: {
                source: "create-customer-submit",
                message: result.error || "create-customer failed",
                context: {
                  statusCode: result.statusCode ?? null,
                  email: values?.email ?? null,
                  accountType: values?.accountType ?? null,
                },
              },
            }).catch(() => { /* non-blocking */ });
          } catch { /* never let reporter throw */ }
        }
        throw new Error(result.error);
      }



      // Auto-login: hand the parent Shopify theme the credentials so the
      // user lands logged-in on the storefront. In iframe mode we fire
      // USER_LOGIN IMMEDIATELY on success - the parent theme reloads in
      // the background while our success screen + scrim stay mounted on
      // top. When the user clicks "Done", CLOSE_IFRAME reveals an
      // already-logged-in storefront with no flash. CLOSE_IFRAME stays
      // deferred to the button click. In standalone mode we exchange
      // directly via the Storefront API. Failures do NOT block success.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const password = (values as any).password as string | undefined;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const fallbackMultipassUrl = ((result.data as any)?.data?.multipassUrl ?? (result.data as any)?.multipassUrl) as string | undefined;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const verifiedSignInUrl = ((result.data as any)?.data?.verifiedSignInUrl ?? (result.data as any)?.verifiedSignInUrl) as string | undefined;
      if (password && values.email) {
        if (isInIframe && fallbackMultipassUrl) {
          // The store refused the password it just saved, so a USER_LOGIN
          // would fail. The success screen opens this link as soon as it mounts.
          try {
            sessionStorage.setItem("dde_on_success_screen", "1");
          } catch {
            // ignore storage failures
          }
          setPendingMultipass(fallbackMultipassUrl);
          setPendingLogin({ email: values.email, password });
        } else if (isInIframe) {
          // Set the success-screen flag SYNCHRONOUSLY before USER_LOGIN
          // fires. The parent's CUSTOMER_DATA(isLoggedIn=true) reply can
          // arrive before SuccessForm mounts and sets it via useEffect  - 
          // without this guard, customerHandler in messages.ts would
          // navigate to /already-logged-in and stack a second success
          // screen on top of the welcome-offer screen.
          try {
            sessionStorage.setItem("dde_on_success_screen", "1");
          } catch {
            // ignore storage failures
          }
          if (verifiedSignInUrl) {
            // The store can refuse a password seconds after accepting it at
            // activation. If the theme reports that, closing the success
            // screen opens this link instead of leaving them signed out.
            setStandbyMultipass(verifiedSignInUrl);
            const standbyEmail = values.email;
            const standbyAttemptId = crypto.randomUUID();
            const reportStandby = (outcome: string) =>
              void recordSignInEvent({
                email: standbyEmail,
                attemptId: standbyAttemptId,
                outcome,
                passwordSource: "new_password",
                evidence: "new_password",
              });
            reportStandby("standby_armed");
            let done = false;
            const stop = () => {
              if (done) return;
              done = true;
              unsubStatus();
              unsubCustomer();
              window.clearTimeout(expiry);
            };
            const unsubStatus = subscribeToType(IframeMessageTypes.LOGIN_STATUS, (msg) => {
              const d = msg.data as { status?: string } | undefined;
              if (d?.status === "error") {
                // A false return means the success screen already closed
                // without the link.
                reportStandby(promoteStandbyMultipass() ? "standby_promoted" : "standby_late");
                stop();
              } else if (d?.status === "success" || d?.status === "confirmed") {
                clearStandbyMultipass();
                stop();
              }
            });
            const unsubCustomer = subscribeToType(IframeMessageTypes.CUSTOMER_DATA, (msg) => {
              if ((msg.data as { isLoggedIn?: boolean } | undefined)?.isLoggedIn) {
                clearStandbyMultipass();
                stop();
              }
            });
            const expiry = window.setTimeout(() => {
              reportStandby("standby_unanswered");
              stop();
            }, 60_000);
          }
          sendMessage(IframeMessageTypes.USER_LOGIN, {
            email: values.email,
            password,
          });
          // Queue same creds for re-flush on closeIframe() - safety net
          // covering races where the parent dropped the first message.
          setPendingLogin({ email: values.email, password });
        } else {
          (async () => {
            try {
              const loginResult = await apiCall<{
                data?: { accessToken?: string; expiresAt?: string };
              }>(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/customer-login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email: values.email, password }),
              });
              const session = loginResult.success ? loginResult.data?.data : undefined;
              if (session?.accessToken) {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const fname = ((values as any).firstName as string | undefined) ?? null;
                saveStoredSession({
                  accessToken: session.accessToken,
                  expiresAt: session.expiresAt,
                  email: values.email,
                  firstName: fname,
                });
                setCustomer({
                  isLoggedIn: true,
                  accessToken: session.accessToken,
                  expiresAt: session.expiresAt,
                  email: values.email,
                  firstName: fname,
                });
              }
            } catch (err) {
              console.warn("customer-login failed (non-blocking):", err);
            }
          })();
        }
      }

      // Welcome-offer code is now minted server-side inside create-customer
      // (generate-discount is internal-only - anyone could previously hit it
      // anonymously to mint unlimited single-use 30% codes). Read it from the
      // same response and surface it the same way as before.
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const envelope = result.data as any;
        const welcomeOffer =
          envelope?.data?.welcomeOffer ??
          envelope?.welcomeOffer ??
          null;
        if ((envelope?.data?.welcomeOfferIneligible ?? envelope?.welcomeOfferIneligible) === true) {
          setWelcomeOfferIneligible(true);
        }
        const guest = envelope?.data?.guestOffer ?? envelope?.guestOffer ?? null;
        if (typeof guest?.code === "string") {
          setGuestOffer({ code: guest.code, endsAt: guest.endsAt ?? null });
        }
        if (welcomeOffer?.code) {
          setDiscountCode(welcomeOffer.code);
          setDiscountExpiry(welcomeOffer.endsAt ?? null);

          // Notify the parent Shopify theme (when embedded as an iframe)
          // that a fresh welcome offer is available. The theme's
          // announcement bar listens for this and saves it to localStorage
          // so the marquee slide appears immediately on subsequent pages.
          try {
            window.parent?.postMessage(
              {
                type: "dd:welcome_offer",
                code: welcomeOffer.code,
                endsAt: welcomeOffer.endsAt ?? null,
                kind: welcomeOfferKind(welcomeOffer.code),
              },
              "*"
            );
          } catch (postErr) {
            console.warn("welcome_offer postMessage failed:", postErr);
          }
        }
      } catch (err) {
        console.warn("welcome_offer extraction failed (non-blocking):", err);
      }
      setWelcomeOfferSettled(true);


      return result.data;
    },
    (errors) => {
      console.log("errors: ", errors);

      // Build a specific, human-readable list so the user sees exactly which
      // field(s) need correcting instead of a generic "fix the field errors"
      // message. This is the fallback when AuthFooter's missing-fields popover
      // didn't catch the failure (e.g. a cross-field superRefine on the full
      // registrationSchema, or a field that isn't covered by any per-step
      // subschema in stepValidations).
      const collected: Array<{ field: string; message: string }> = [];
      const seen = new Set<string>();
      const visit = (node: unknown, path: string) => {
        if (!node || typeof node !== "object") return;
        const obj = node as Record<string, unknown> & { message?: unknown };
        if (typeof obj.message === "string" && obj.message && path) {
          if (!seen.has(path)) {
            seen.add(path);
            collected.push({ field: path, message: obj.message });
          }
          return;
        }
        for (const [key, value] of Object.entries(obj)) {
          if (key === "ref" || key === "type" || key === "message" || key === "types") continue;
          visit(value, path ? `${path}.${key}` : key);
        }
      };
      visit(errors, "");

      // Try to focus the first failing field so it scrolls into view if it's
      // currently mounted (e.g. user advanced past summary by other means).
      try {
        const firstField = collected[0]?.field.split(".")[0] as ValidFieldNames | undefined;
        if (firstField) setFocus(firstField);
      } catch {
        /* non-focusable field - ignore */
      }

      let message = "Please fix the field errors and try again.";
      if (collected.length > 0) {
        const labelFor = (path: string): string => {
          const top = path.split(".")[0] as ValidFieldNames;
          return FIELD_DISPLAY_NAMES[top] || top;
        };
        const lines = collected
          .slice(0, 6)
          .map((e) => `• ${labelFor(e.field)} - ${e.message}`);
        const extra = collected.length > 6 ? `\n…and ${collected.length - 6} more.` : "";
        message = `Please correct the following:\n${lines.join("\n")}${extra}`;
      }

      setError("root.form", {
        type: "validation",
        message,
      });
      reportSubmitErrorMessage(message);
    }
  );

  const getValidationStatus = useCallback(
    (fields: ValidFieldNames | ValidFieldNames[]): ValidationStatus => {
      if (!Array.isArray(fields)) {
        fields = [fields];
      }

      const hasErrors = fields.some((field) => errors[field as ValidFieldNames]);
      if (hasErrors) {
        return "error";
      }

      const allDirty = fields.every((field) => dirtyFields[field as ValidFieldNames]);
      if (allDirty) {
        return "complete";
      }

      return "in-progress";
    },
    [errors, dirtyFields]
  );

  const fields = watch();
  const { isFormValid, fullErrors } = useMemo(() => {
    const currentData = fields;
    const result = registrationSchema.safeParse(currentData);
    const fullErrors: ReturnType<typeof z.treeifyError<RegistrationFormData>> = result.success
      ? { errors: [], properties: {} }
      : z.treeifyError(result.error);
    return {
      isFormValid: result.success,
      fullErrors,
    };
  }, [fields]);

  // On mount, populate form with stored values and initial values
  useEffect(() => {
    // Allowed accountType values per the CURRENT schema. Older builds
    // accepted additional values (e.g. "licensed_stylist") that have since
    // been removed - leaving a stale value in localStorage would crash the
    // zodResolver's discriminatedUnion lookup. Strip anything unknown so
    // the user is dropped back on the account-type step.
    const ALLOWED_ACCOUNT_TYPES = new Set(["professional", "salon", "student"]);
    const sanitizedStored = storedForm ? { ...storedForm } : null;
    if (
      sanitizedStored &&
      sanitizedStored.accountType !== undefined &&
      !ALLOWED_ACCOUNT_TYPES.has(sanitizedStored.accountType as string)
    ) {
      delete sanitizedStored.accountType;
    }

    // Geography drift: if persisted countryCode is no longer in our country
    // list, drop both country and province. If country is still valid but
    // provinceCode is no longer one of its subdivisions, drop just the
    // province. Without this, the Select renders blank but the regex-light
    // schema still passes - Shopify then rejects the address at submit with
    // a generic failure.
    if (sanitizedStored) {
      // Cast through unknown to drop the per-branch discriminated-union
      // narrowing - address fields only live on the salon branch, but we
      // want to defensively scrub regardless of which branch was stored.
      const geo = sanitizedStored as unknown as {
        countryCode?: string;
        provinceCode?: string;
      };
      const cc = geo.countryCode;
      const country = cc ? countries.find((c) => c.code === cc) : undefined;
      if (cc && !country) {
        delete geo.countryCode;
        delete geo.provinceCode;
      } else if (country) {
        const pc = geo.provinceCode;
        if (pc && !country.subdivisions.some((s) => s.code === pc)) {
          delete geo.provinceCode;
        }
      }
    }



    // phoneCountryCode format drift: the select renders by `iso` ("us"),
    // but older builds persisted the dial-code ("+1") or ISO-3166 country
    // ("US"). A stale value leaves the country select visually blank on
    // resume even though schema validation still passes. Normalize back
    // to the lowercase iso key the select expects.
    if (sanitizedStored) {
      const phone = sanitizedStored as unknown as { phoneCountryCode?: string };
      const stored = phone.phoneCountryCode;
      if (stored && !countryCodes.some((c) => c.iso === stored)) {
        const match = countryCodes.find(
          (c) => c.code === stored || c.country === stored || c.iso === stored.toLowerCase()
        );
        if (match) phone.phoneCountryCode = match.iso;
        else delete phone.phoneCountryCode;
      }
    }


    const restoreFieldOptions = {
      shouldDirty: true,
      shouldTouch: false,
      shouldValidate: false,
    };

    if (sanitizedStored) {
      Object.entries(sanitizedStored).forEach(([key, value]) => {
        setValue(key as ValidFieldNames, value, restoreFieldOptions);
      });
    }
    if (initialValues) {
      Object.entries(initialValues).forEach(([key, value]) => {
        setValue(key as ValidFieldNames, value, restoreFieldOptions);
      });
    }
    // Restoring data must not validate the entire registration. A stored atom
    // always contains the default values, including on a genuinely fresh
    // private visit, so a mount-time trigger painted every required field red.
    // Step validation still runs when the user presses Continue.

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // After restore, HEAD-check any persisted file-upload URLs and drop dead
  // ones. Files live in the private `registration-documents` bucket and are
  // served through the `get-image` edge function - bucket lifecycle, manual
  // deletion, or a re-upload elsewhere can leave a populated array of URLs
  // that pass the per-step gate (length > 0) but 404 at submit, which used
  // to surface as a generic "registration failure". Removing dead entries
  // here forces the user back through the file step with an inline error.
  useEffect(() => {
    const FILE_FIELDS: ValidFieldNames[] = [
      "licenseProofFiles",
      "enrollmentProofFiles",
      "taxExemptFile",
    ];
    let cancelled = false;

    const checkUrl = async (url: string): Promise<boolean> => {
      try {
        const res = await fetch(url, {
          method: "GET",
          headers: { Range: "bytes=0-0" },
          cache: "no-store",
        });
        return res.ok || res.status === 206;
      } catch {
        return false;
      }
    };

    (async () => {
      for (const field of FILE_FIELDS) {
        const current = storedForm?.[field as keyof typeof storedForm] as unknown;
        if (!Array.isArray(current) || current.length === 0) continue;
        // Only check plain string URLs - in-progress UploadFileItem objects
        // aren't persisted, but guard just in case.
        const urls = current.filter((v): v is string => typeof v === "string");
        if (urls.length === 0) continue;

        const liveness = await Promise.all(urls.map(checkUrl));
        if (cancelled) return;

        const surviving = urls.filter((_, i) => liveness[i]);
        if (surviving.length === urls.length) continue;

        // Some (or all) entries are dead - replace with survivors.
        setValue(field, surviving as never, dirtyFieldOptions);
        if (surviving.length === 0) {
          setError(field, {
            type: "server",
            message:
              "Previously uploaded file is no longer available - please re-upload.",
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setStoredFormValues = useCallback(
    ({ values }: FormStateWithValues) => {
      type ValueType = (typeof values)[keyof typeof values];
      const newStore = Object.entries(values).reduce((acc, [key, value]: [string, ValueType]) => {
        // SECURITY: never persist password / confirmPassword to storage.
        // We collect them on the create-password step but only keep them in
        // react-hook-form memory until submit, then they're cleared.
        if (key === "password" || key === "confirmPassword") {
          return acc;
        }
        if (
          (Array.isArray(value) && value.length === 0) ||
          (Array.isArray(value) && typeof value[0] === "object" && value[0].file instanceof File)
        ) {
          return acc;
        }

        if (value !== undefined && value !== "") {
          acc[key] = value;
        }

        return acc;
      }, {} as Partial<RegistrationFormData>);
      setStoredForm(newStore);
    },
    [setStoredForm]
  );

  const clearFormErrors = useCallback(
    ({ errors, values }: FormStateWithValues) => {
      const valuesSignature = JSON.stringify(values ?? {});
      const previousValuesSignature = lastSubscribedValuesSignature.current;
      lastSubscribedValuesSignature.current = valuesSignature;

      // Clear form errors only after a real value edit. Calling setError also
      // notifies subscribers with the same values; clearing on that notification
      // erased duplicate-email errors immediately after they were set.
      if (errors?.root?.form && !isSubmitting && previousValuesSignature !== null && previousValuesSignature !== valuesSignature) {
        clearErrors("root.form");
        setErrorActions([]);
        reportSubmitErrorMessage(null);
      }
    },
    [clearErrors, isSubmitting]
  );

  useEffect(() => {
    const callback = subscribe({
      formState: {
        values: true,
      },
      callback: (formState) => {
        setStoredFormValues(formState);
        clearFormErrors(formState);
      },
    });

    return () => callback();
  }, [subscribe, setStoredForm, setStoredFormValues, clearFormErrors]);

  const reset = useCallback(
    (values: Partial<RegistrationFormData> = {}) => {
      const resetValues = { ...defaultValues, ...values };
      hookFormReset(resetValues);
      setStoredFormValues({ values: resetValues });
    },
    [hookFormReset, setStoredFormValues]
  );

  const setSubmitError = useCallback(
    (
      input:
        | {
            message: string;
            actions?: Array<{ type: string; label: string; url?: string }>;
          }
        | null
    ) => {
      if (!input) {
        reportSubmitErrorMessage(null);
        setErrorActions([]);
        clearErrors("root.form");
        return;
      }
      const { message, actions = [] } = input;
      reportSubmitErrorMessage(message);
      setErrorActions(actions);
      setError("root.form", { type: "manual", message });
    },
    [setError, clearErrors, reportSubmitErrorMessage]
  );

  const value: FormDataContextType = {
    register,
    control,
    watch,
    reset,
    setError,
    clearErrors,
    setFocus,
    submitForm,
    setValue,
    formState,
    subscribe,
    getValidationStatus,
    errors,
    dirtyFields,
    isFormValid,
    fullErrors,
    isSubmitted,
    isSubmitSuccessful,
    isSubmitting,
    errorActions,
    submitErrorMessage,
    submitFailureCount,
    serverErrorField,
    emailConflict,
    setEmailConflict,
    setSubmitError,
    discountCode,
    discountExpiry,
    welcomeOfferSettled,
    welcomeOfferIneligible,
    guestOffer,
  };

  return <FormDataContext.Provider value={value}>{children}</FormDataContext.Provider>;
}

// Hook to consume the context
export function useFormData(): FormDataContextType {
  const context = useContext(FormDataContext);

  if (!context) {
    throw new Error("useFormData must be used within a FormDataProvider");
  }

  return context;
}
