"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import { useAuth } from "@/components/auth/auth-provider";
import {
  signInWithPassword,
  signUpWithPassword,
  sendPasswordReset,
  updatePassword,
  signInWithGoogle,
} from "@/lib/auth-client";
import { cn } from "@/lib/utils";
import { LogIn, UserPlus, KeyRound, ShieldCheck } from "lucide-react";

type Mode = "signin" | "signup" | "reset" | "update-password";

const MODES: Record<Mode, string> = {
  signin: "Sign in",
  signup: "Create account",
  reset: "Reset password",
  "update-password": "Set a new password",
};

function safeNext(raw: string | null): string {
  // Only same-origin relative paths are allowed as post-login redirects.
  if (!raw) return "/";
  return raw.startsWith("/") && !raw.startsWith("//") ? raw : "/";
}

function LoginInner() {
  const router = useRouter();
  const params = useSearchParams();
  const { status, refresh } = useAuth();

  const [mode, setMode] = useState<Mode>("signin");
  const [appliedModeParam, setAppliedModeParam] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Adjust state during render (React-recommended pattern) when the URL
  // ?mode= changes (e.g. recovery link lands with mode=update-password).
  const modeParam = params.get("mode");
  if (modeParam !== appliedModeParam) {
    setAppliedModeParam(modeParam);
    if (modeParam && modeParam in MODES) setMode(modeParam as Mode);
  }

  // Already signed in -> leave the login page (except while setting a
  // new password from a recovery link, which requires the session).
  useEffect(() => {
    if (status === "authed" && mode !== "update-password") {
      router.replace(safeNext(params.get("next")));
    }
  }, [status, mode, router, params]);

  const friendlyError = (err: unknown): string => {
    const msg = err instanceof Error ? err.message : String(err);
    if (/invalid login credentials/i.test(msg))
      return "Wrong email or password.";
    if (/email not confirmed/i.test(msg))
      return "Please confirm your email first (check your inbox, including spam).";
    if (/user already registered/i.test(msg))
      return "This email is already registered — sign in instead.";
    if (/password.*at least|should be at least/i.test(msg))
      return "Password is too weak (minimum 8 characters).";
    // Supabase per-minute cooldown: "For security purposes, you can only
    // request this after NN seconds." and the hourly cap variant.
    if (
      /over_email_send_rate_limit|security purposes|only request this after|email rate limit/i.test(
        msg,
      )
    )
      return "Too many confirmation emails requested — please wait a minute (or a bit longer) and try again.";
    if (/rate limit|too many/i.test(msg))
      return "Too many attempts — please wait a minute.";
    if (/provider.*(not enabled|not supported)|google/i.test(msg))
      return "Google sign-in is not enabled yet on the auth server.";
    if (/signups not allowed/i.test(msg))
      return "New sign-ups are currently disabled on the auth server.";
    return msg || "Authentication failed.";
  };

  const onSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setError(null);
      setNotice(null);
      setBusy(true);
      try {
        if (mode === "signin") {
          await signInWithPassword(email.trim(), password);
          await refresh();
          router.replace(safeNext(params.get("next")));
        } else if (mode === "signup") {
          if (password.length < 8) {
            setError("Password must be at least 8 characters.");
            return;
          }
          const { needsEmailConfirmation } = await signUpWithPassword(
            email.trim(),
            password,
          );
          if (needsEmailConfirmation) {
            setNotice(
              `Account created for ${email.trim()}. A confirmation email was sent — check your inbox (and spam). It may take a few minutes; wait ~1 minute before requesting another one. After confirming, sign in.`,
            );
            setMode("signin");
          } else {
            await refresh();
            router.replace(safeNext(params.get("next")));
          }
        } else if (mode === "reset") {
          await sendPasswordReset(email.trim());
          setNotice("Password reset email sent. Check your inbox.");
        } else if (mode === "update-password") {
          if (password !== password2) {
            setError("Passwords do not match.");
            return;
          }
          if (password.length < 8) {
            setError("Password must be at least 8 characters.");
            return;
          }
          await updatePassword(password);
          setNotice("Password updated.");
          setMode("signin");
          setPassword("");
          setPassword2("");
        }
      } catch (err) {
        setError(friendlyError(err));
      } finally {
        setBusy(false);
      }
    },
    [mode, email, password, password2, refresh, router, params],
  );

  const onGoogle = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      await signInWithGoogle();
      // OAuth redirects away; no local navigation here.
    } catch (err) {
      setError(friendlyError(err));
      setBusy(false);
    }
  }, []);

  if (status === "loading") {
    return (
      <div className="mx-auto max-w-md px-4 py-16">
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    );
  }

  if (status === "unavailable") {
    return (
      <div className="mx-auto max-w-md px-4 py-16">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck className="size-5 text-muted-foreground" />
              Sign in
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">
              Authentication is not fully configured on the server yet (the
              publishable key is missing from the Worker environment). The
              platform stays fully usable without an account — market data,
              scanner, signals, news and charts are public.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-md px-4 py-12">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {mode === "signup" ? (
              <UserPlus className="size-5 text-primary" />
            ) : mode === "reset" || mode === "update-password" ? (
              <KeyRound className="size-5 text-primary" />
            ) : (
              <LogIn className="size-5 text-primary" />
            )}
            {MODES[mode]}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {notice && (
            <p
              className="mb-4 rounded-md border border-long/30 bg-long/10 px-3 py-2 text-sm text-long"
              role="status"
            >
              {notice}
            </p>
          )}
          {error && (
            <p
              className="mb-4 rounded-md border border-short/30 bg-short/10 px-3 py-2 text-sm text-short"
              role="alert"
            >
              {error}
            </p>
          )}

          {mode !== "update-password" && (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              onClick={onGoogle}
              disabled={busy}
            >
              Continue with Google
            </Button>
          )}

          {mode !== "update-password" && (
            <div className="my-4 flex items-center gap-3">
              <Separator className="flex-1" />
              <span className="text-xs uppercase tracking-wider text-muted-foreground">
                or email
              </span>
              <Separator className="flex-1" />
            </div>
          )}

          <form onSubmit={onSubmit} className="space-y-4">
            {mode !== "update-password" && (
              <div className="space-y-1.5">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  disabled={busy}
                />
              </div>
            )}

            {mode !== "reset" && (
              <div className="space-y-1.5">
                <Label htmlFor="password">
                  {mode === "update-password" ? "New password" : "Password"}
                </Label>
                <Input
                  id="password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete={
                    mode === "signin" ? "current-password" : "new-password"
                  }
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 8 characters"
                  disabled={busy}
                />
              </div>
            )}

            {mode === "update-password" && (
              <div className="space-y-1.5">
                <Label htmlFor="password2">Confirm new password</Label>
                <Input
                  id="password2"
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={password2}
                  onChange={(e) => setPassword2(e.target.value)}
                  disabled={busy}
                />
              </div>
            )}

            <Button type="submit" className="w-full" disabled={busy}>
              {busy
                ? "Working…"
                : mode === "signin"
                  ? "Sign in"
                  : mode === "signup"
                    ? "Create account"
                    : mode === "reset"
                      ? "Send reset email"
                      : "Update password"}
            </Button>
          </form>

          <div className="mt-4 flex flex-col gap-1 text-center text-xs text-muted-foreground">
            {mode === "signin" && (
              <>
                <span>
                  No account?{" "}
                  <button
                    type="button"
                    className={cn(
                      "underline underline-offset-2 hover:text-foreground",
                    )}
                    onClick={() => {
                      setMode("signup");
                      setError(null);
                      setNotice(null);
                    }}
                  >
                    Create one
                  </button>
                </span>
                <span>
                  <button
                    type="button"
                    className="underline underline-offset-2 hover:text-foreground"
                    onClick={() => {
                      setMode("reset");
                      setError(null);
                      setNotice(null);
                    }}
                  >
                    Forgot your password?
                  </button>
                </span>
              </>
            )}
            {(mode === "signup" || mode === "reset") && (
              <span>
                <button
                  type="button"
                  className="underline underline-offset-2 hover:text-foreground"
                  onClick={() => {
                    setMode("signin");
                    setError(null);
                    setNotice(null);
                  }}
                >
                  Back to sign in
                </button>
              </span>
            )}
            {mode === "update-password" && (
              <span>
                After updating you will be asked to sign in again.{" "}
                <Link href="/" className="underline underline-offset-2">
                  Back to dashboard
                </Link>
              </span>
            )}
          </div>
        </CardContent>
      </Card>

      <p className="mt-4 text-center text-xs text-muted-foreground">
        Public market data stays available to everyone. Journal records are
        stored per account in this browser (with optional Supabase sync); the
        watchlist is shared platform-wide.
      </p>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-md px-4 py-16">
          <Skeleton className="h-72 w-full rounded-xl" />
        </div>
      }
    >
      <LoginInner />
    </Suspense>
  );
}
