import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { formatPhoneNumber, isNanpPhoneCountry } from "@/lib/validations/form-utils";
import { toE164 } from "@/lib/phone-e164";

import { TextInput } from "@/components/TextInput";
import { SelectInput } from "@/components/SelectInput";
import { dirtyFieldOptions, useForm } from "../context";
import { PrivacyPolicyContent, TermsOfServiceContent } from "../legal-content";
import { CountryFlag } from "./ContactBasicsStep";
import { countryCodes } from "@/data/country-codes";
import { isSmsOptInCountry } from "@/data/locations";
import { useAutoApproval, useSummaryStepEnabled, useGatedOfferEnabled } from "@/lib/app-settings";

export const WelcomeOfferStep = () => {
  const {
    register,
    control,
    watch,
    errors,
    currentStep,
    setValue,
    goToNextStep,
    goToPrevStep,
    submitForm,
    isSubmitting,
  } = useForm();
  // In auto-approval mode this step now sits BEFORE the faux "assessing"
  // screen, so the real submit happens on create-password. In non-auto mode
  // this step is the final gate only when the review/summary step is hidden.
  const { enabled: autoApprove } = useAutoApproval();
  const { enabled: summaryStepEnabled } = useSummaryStepEnabled();
  const isFinalSubmitStep = !autoApprove && !summaryStepEnabled;

  const [showTerms, setShowTerms] = useState(false);
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [isEditingPhone, setIsEditingPhone] = useState(false);
  const [phoneError, setPhoneError] = useState<string | null>(null);

  const [acceptsMarketing, acceptsSmsMarketing, phoneNumber, phoneCountryCode] = watch([
    "acceptsMarketing",
    "acceptsSmsMarketing",
    "phoneNumber",
    "phoneCountryCode",
  ]);

  

  const phoneValid = toE164(phoneNumber, phoneCountryCode).ok;
  // No EU or UK SMS program yet (sender, opt-in rules and disclosure are
  // US-only), so those phone countries get an email-only opt-in. The server
  // also refuses SMS consent for them.
  const smsAllowed = isSmsOptInCountry(countryCodes.find((c) => c.iso === phoneCountryCode)?.country);
  useEffect(() => {
    if (!smsAllowed && acceptsSmsMarketing) setValue("acceptsSmsMarketing", false, dirtyFieldOptions);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [smsAllowed, acceptsSmsMarketing]);

  const smsOn = smsAllowed && !!acceptsSmsMarketing;
  const emailOn = !!acceptsMarketing;
  const subscribed = smsOn || emailOn;
  const { enabled: offerOn } = useGatedOfferEnabled();

  const countryCodeOptions = countryCodes.map((country) => ({
    value: country.iso,
    label: (
      <span className="flex items-center gap-2">
        <CountryFlag iso={country.iso} />
        <span>{country.code}</span>
        <span className="text-muted-foreground text-xs">({country.name})</span>
      </span>
    ),
    triggerContent: (
      <span className="flex items-center gap-2">
        <CountryFlag iso={country.iso} />
        <span>{country.code}</span>
      </span>
    ),
  }));

  // One opt-in covers both channels: selecting it subscribes the user to texts
  // AND emails, so we set both consent fields together.
  const toggleSubscribe = () => {
    if (smsOn || emailOn) {
      setValue("acceptsSmsMarketing", false, dirtyFieldOptions);
      setValue("acceptsMarketing", false, dirtyFieldOptions);
      return;
    }
    setPhoneError(null);
    if (!smsAllowed) {
      setValue("acceptsMarketing", true, dirtyFieldOptions);
      return;
    }
    if (!phoneValid) {
      setPhoneError("Add a valid mobile number so we can text you when you're approved.");
      setIsEditingPhone(true);
      return;
    }
    setValue("acceptsSmsMarketing", true, dirtyFieldOptions);
    setValue("acceptsMarketing", true, dirtyFieldOptions);
  };

  // Render the step's actions into the shared sticky footer slot at the bottom of the viewport
  const [footerSlot, setFooterSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setFooterSlot(document.getElementById("step-footer-slot"));
  }, []);

  const OptInRow = ({
    checked,
    onClick,
    title,
    description,
    badge,
    meta,
    legal,
    children,
  }: {
    checked: boolean;
    onClick: () => void;
    title: string;
    description?: ReactNode;
    badge?: string;
    meta?: ReactNode;
    legal?: ReactNode;
    children?: ReactNode;
  }) => (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={checked}
      className={`relative w-full text-left rounded-[15px] border transition-all duration-300 ${
        checked
          ? "border-foreground/20 bg-background/80 backdrop-blur-xl shadow-card"
          : "border-border/50 bg-background/45 backdrop-blur-md hover:border-foreground/25 border-shimmer"
      }`}
    >
      <span className="flex gap-[15px] px-[20px] pt-[20px] pb-[20px]">
        <span
          className={`mt-[1px] w-[22px] h-[22px] rounded-full border-2 flex items-center justify-center shrink-0 transition-colors ${
            checked ? "border-foreground bg-foreground" : "border-foreground/25 bg-background"
          }`}
        >
          {checked && <Check className="w-[13px] h-[13px] text-background" strokeWidth={3} />}
        </span>

          <span className="min-w-0 flex-1 block text-left">
            <span className="text-[15px] font-medium leading-[1.35] text-foreground">
              {title}
            </span>
            {badge && (
              <span className="inline-flex items-center ml-[8px] rounded-full bg-foreground px-[10px] py-[5px] font-grotesk text-[11px] font-medium uppercase leading-none text-background">
                {badge}
              </span>
            )}

            {meta && <span className="block mt-[8px] mb-[12px]">{meta}</span>}

            {description && (
              <span className="block mt-[8px] text-[13px] text-muted-foreground leading-[1.55]">
                {description}
              </span>
            )}

            {children}
          </span>
      </span>

      {legal && (
        <span className="block w-full px-[20px] py-[14px] bg-muted/50 border-t border-border/50 text-[10.5px] leading-[1.55] text-muted-foreground/70">
          {legal}
        </span>
      )}
    </button>
  );




  return (
    <div className="space-y-[clamp(12px,2vh,25px)]">
    <div className="pt-[clamp(8px,1.5vh,16px)] space-y-[clamp(5px,1vh,10px)] text-center animate-stagger-1">
        <h1 className="font-termina font-medium uppercase text-xl sm:text-2xl md:text-3xl text-foreground leading-[1.1] text-balance">
          {offerOn ? "Save 15% on your first order" : "Know the moment you're approved"}
        </h1>
      </div>

      <div className="w-full max-w-[30rem] mx-auto space-y-[20px] animate-stagger-2">
        <div className="rounded-[15px] border border-border/40 bg-muted/40 backdrop-blur-md p-[20px] space-y-[20px]">
          <div className="text-center space-y-[5px]">
            <h2 className="font-grotesk text-[17px] font-medium text-foreground leading-[1.3]">
              {offerOn ? "Subscribe and save" : "Stay in the loop"}
            </h2>
          </div>

          {smsAllowed ? (
          <OptInRow
            checked={subscribed}
            onClick={toggleSubscribe}
            badge={offerOn ? "Save 15%" : undefined}
            title="Text me when I'm approved to shop & with pro-only deals"
            description="We'll text and email you the moment you're approved, plus pro-only deals."
            legal={
              <>
                By checking this box, you agree to receive recurring automated texts (approx. 4 msgs/month) from
                Drop Dead Extensions at the number provided. Consent is not a condition of purchase.
                Msg &amp; data rates may apply. Reply STOP to cancel, HELP for help. See our{" "}
                <button
                  type="button"
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); setShowTerms(true); }}
                  className="underline underline-offset-2 text-foreground/80 hover:text-foreground transition-colors"
                >
                  Terms
                </button>
                {" & "}
                <button
                  type="button"
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); setShowPrivacy(true); }}
                  className="underline underline-offset-2 text-foreground/80 hover:text-foreground transition-colors"
                >
                  Privacy Policy
                </button>
                .
              </>
            }
          />
          ) : (
          <OptInRow
            checked={subscribed}
            onClick={toggleSubscribe}
            badge={offerOn ? "Save 15%" : undefined}
            title="Email me when I'm approved to shop & with pro-only deals"
            description="We'll email you the moment you're approved, plus pro-only deals."
            // Must stay word for word with EMAIL_DISCLOSURE in create-customer,
            // which is logged as the text the applicant saw.
            legal="Email me about promotions, new products & deals - Marketing emails from Drop Dead Extensions. Unsubscribe anytime."
          />
          )}
        </div>



        {phoneError && <p className="text-xs text-destructive">{phoneError}</p>}

        {isEditingPhone && (
          <div className="space-y-[10px] animate-fade-in text-left pt-[5px]" onClick={(e) => e.stopPropagation()}>
            <div className="flex gap-[10px]">
              <div className="w-[110px]">
                <SelectInput
                  name="phoneCountryCode"
                  control={control}
                  error={errors.phoneCountryCode}
                  options={countryCodeOptions}
                  placeholder="Select"
                  className="w-full"
                />
              </div>
              <TextInput
                name="phoneNumber"
                type="tel"
                register={register}
                error={errors.phoneNumber}
                placeholder={isNanpPhoneCountry(phoneCountryCode) ? "(555) 123-4567" : "Mobile number"}
                autoComplete="tel-national"
                autoFocus
                onBlur={(event) => {
                  setValue(
                    "phoneNumber",
                    formatPhoneNumber(event.target.value, watch("phoneCountryCode") as string | undefined)
                  );
                }}
              />
            </div>
            <button
              type="button"
              onClick={() => setIsEditingPhone(false)}
              className="block mx-auto text-xs font-medium text-foreground hover:text-foreground/70 transition-colors"
            >
              Done editing
            </button>
          </div>
        )}
      </div>


      <Dialog open={showTerms} onOpenChange={setShowTerms}>
        <DialogContent className="max-w-2xl max-h-[85vh]">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold">Terms of Service</DialogTitle>
          </DialogHeader>
          <ScrollArea className="h-[60vh] pr-4">
            <TermsOfServiceContent />
          </ScrollArea>
        </DialogContent>
      </Dialog>

      <Dialog open={showPrivacy} onOpenChange={setShowPrivacy}>
        <DialogContent className="max-w-2xl max-h-[85vh]">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold">Privacy Policy</DialogTitle>
          </DialogHeader>
          <ScrollArea className="h-[60vh] pr-4">
            <PrivacyPolicyContent />
          </ScrollArea>
        </DialogContent>
      </Dialog>

      {footerSlot &&
        createPortal(
          <div className="lg:max-w-[38rem] mx-auto flex flex-col gap-[10px]">
            <div className="flex gap-[10px]">
              <Button
                type="button"
                variant="outline"
                size="pill-lg"
                onClick={goToPrevStep}
                aria-label="Go back"
                className="w-[55px] p-0 border-border hover:bg-muted/60 hover:border-foreground/30 group active:bg-muted/80 active:scale-95 transition-transform shrink-0"
              >
                <ArrowLeft
                  className="w-[18px] h-[18px] transition-transform duration-150 group-active:-translate-x-1"
                  aria-hidden="true"
                />
              </Button>
              <Button
                type="button"
                size="pill-lg"
                disabled={isSubmitting}
                onClick={() => (isFinalSubmitStep ? void submitForm() : goToNextStep())}
                className="flex-1 bg-foreground text-background hover:bg-foreground font-medium text-sm sm:text-base tracking-wide whitespace-normal leading-tight group active:scale-[0.98] transition-transform"
              >
                <span className="text-center">
                  {isSubmitting
                    ? "Creating account..."
                    : isFinalSubmitStep
                      ? "Create account & continue"
                      : "Continue"}
                </span>
                <ArrowRight className="w-[18px] h-[18px] transition-all duration-150 group-hover:w-[24px] group-hover:translate-x-0.5 group-active:translate-x-1 shrink-0" />
              </Button>
            </div>
          </div>,
          footerSlot
        )}
    </div>
  );
};
