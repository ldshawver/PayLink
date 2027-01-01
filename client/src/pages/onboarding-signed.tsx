import { CheckCircle2 } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";

/** Where Documenso sends a signer after an onboarding document. Public: a contractor can sign before setting up their account. */
export default function OnboardingSignedPage() {
  const { user } = useAuth();
  const contractor = user?.role === "contractor" || user?.role === "employee";
  const next = !user
    ? { href: `/login?returnTo=${encodeURIComponent("/app/my-onboarding")}`, label: "Sign in to continue", text: "Sign in to see what's left. If you haven't set up your account yet, use the link in your invitation email." }
    : contractor ? { href: "/app/my-onboarding", label: "Continue onboarding", text: "See what's left to finish." }
    : { href: "/app/contractor-onboarding", label: "Back to contractor onboarding", text: "You can follow the contractor's progress there." };
  return (
    <main className="min-h-screen flex items-center justify-center p-6 bg-background text-foreground">
      <div className="max-w-md space-y-4 text-center" data-testid="page-onboarding-signed">
        <CheckCircle2 className="h-10 w-10 mx-auto text-green-600" aria-hidden />
        <h1 className="text-xl font-semibold">Thank you. You're done with this document</h1>
        <p className="text-sm text-muted-foreground">MyPayLink records your signature once it is verified, usually within a few minutes. {next.text}</p>
        <Button asChild><a href={next.href} data-testid="link-onboarding-continue">{next.label}</a></Button>
      </div>
    </main>
  );
}
