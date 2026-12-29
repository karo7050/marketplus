"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { useAuth } from "@/components/auth/auth-provider";
import { updatePassword } from "@/lib/auth-client";
import { Settings, ShieldCheck, LogOut, Lock, LogIn } from "lucide-react";

function SettingsInner() {
  const { status, me, refresh, signOutAll } = useAuth();

  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onChangePassword = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setError(null);
      setNotice(null);
      if (pw !== pw2) {
        setError("Passwords do not match.");
        return;
      }
      if (pw.length < 8) {
        setError("Password must be at least 8 characters.");
        return;
      }
      setBusy(true);
      try {
        await updatePassword(pw);
        setNotice("Password updated.");
        setPw("");
        setPw2("");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Update failed.");
      } finally {
        setBusy(false);
      }
    },
    [pw, pw2],
  );

  if (status === "loading") {
    return (
      <div className="mx-auto max-w-2xl px-4 py-12">
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }

  if (status === "unavailable") {
    return (
      <div className="mx-auto max-w-2xl px-4 py-12">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Settings className="size-5 text-primary" />
              Settings
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">
              Authentication is not fully configured on the server yet.
              Everything else on the platform keeps working — market data,
              scanner, signals, news and charts are public.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (status === "anon") {
    return (
      <div className="mx-auto max-w-2xl px-4 py-12">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Settings className="size-5 text-primary" />
              Settings
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">
              You are browsing without an account. Sign in to sync your trading
              journal across devices and to manage your account password.
              Market data, scanner, signals, news and charts stay public.
            </p>
            <Button asChild className="mt-4">
              <Link href="/login">
                <LogIn className="mr-2 size-4" />
                Sign in / Create account
              </Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const role = me?.profile?.role ?? "USER";

  return (
    <div className="mx-auto max-w-2xl space-y-6 px-4 py-12">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Settings className="size-5 text-primary" />
            Settings
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">
                {me?.profile?.display_name || me?.user.email || "—"}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {me?.user.email || ""}
              </p>
            </div>
            <Badge
              variant={role === "ADMIN" ? "default" : "secondary"}
              className="shrink-0"
            >
              {role}
            </Badge>
          </div>
          <Separator />
          <div className="grid gap-2 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Email confirmed</span>
              <span className="font-medium">
                {me?.user.email_confirmed ? "Yes" : "Pending"}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Account created</span>
              <span className="font-medium">
                {me?.user.created_at
                  ? new Date(me.user.created_at).toLocaleDateString("en-US")
                  : "—"}
              </span>
            </div>
          </div>
          <div className="flex items-start gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-long" />
            <span>
              Your identity is verified server-side on every request — the
              browser never self-reports who you are.
            </span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Lock className="size-4 text-muted-foreground" />
            Change password
          </CardTitle>
        </CardHeader>
        <CardContent>
          {notice && (
            <p className="mb-3 rounded-md border border-long/30 bg-long/10 px-3 py-2 text-sm text-long">
              {notice}
            </p>
          )}
          {error && (
            <p className="mb-3 rounded-md border border-short/30 bg-short/10 px-3 py-2 text-sm text-short">
              {error}
            </p>
          )}
          <form onSubmit={onChangePassword} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="newpw">New password</Label>
              <Input
                id="newpw"
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={pw}
                onChange={(e) => setPw(e.target.value)}
                placeholder="At least 8 characters"
                disabled={busy}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="newpw2">Confirm new password</Label>
              <Input
                id="newpw2"
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={pw2}
                onChange={(e) => setPw2(e.target.value)}
                disabled={busy}
              />
            </div>
            <Button type="submit" disabled={busy}>
              {busy ? "Updating…" : "Update password"}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Sessions</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="mb-3 text-sm text-muted-foreground">
            Sign out of this device, or revoke every session everywhere
            (other browsers, other devices).
          </p>
          <Button
            variant="destructive"
            onClick={() => void signOutAll()}
            disabled={busy}
          >
            <LogOut className="mr-2 size-4" />
            Sign out everywhere
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

export default function SettingsPage() {
  return <SettingsInner />;
}
