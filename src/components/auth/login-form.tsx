"use client";

import * as React from "react";
import { AlertTriangle, LockKeyhole, ShieldAlert } from "lucide-react";
import { signInAction, type SignInFormState } from "@/app/actions/auth";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface LoginFormProps {
  nextPath: string;
  setupRequired: boolean;
  missingKeys?: string[];
  privilegedKeyRejected?: boolean;
  reason?: string;
}

const INITIAL_STATE: SignInFormState = { error: null };

export function LoginForm({
  nextPath,
  setupRequired,
  missingKeys = [],
  privilegedKeyRejected = false,
  reason,
}: LoginFormProps) {
  const [state, formAction, isPending] = React.useActionState(
    signInAction,
    INITIAL_STATE,
  );

  const showSessionExpired = !setupRequired && reason === "session_expired";
  const isProduction = process.env.NODE_ENV === "production";

  return (
    <Card className="w-full max-w-md">
      <CardHeader className="space-y-2">
        <div className="flex items-center gap-2.5">
          <div
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary text-xs font-semibold text-primary-foreground"
          >
            EP
          </div>
          <div>
            <CardTitle className="text-lg">Sign in to EnterprisePilot</CardTitle>
            <CardDescription className="text-xs">
              Provisioned organization accounts only (no public registration)
            </CardDescription>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {setupRequired && (
          <div
            role="alert"
            className="rounded-md border border-amber-300 bg-amber-50/90 p-3.5 text-xs text-amber-950"
          >
            <div className="flex items-start gap-2">
              <ShieldAlert
                className="mt-0.5 size-4 shrink-0 text-amber-800"
                aria-hidden="true"
              />
              <div className="space-y-1.5">
                <p className="font-semibold">Supabase Setup Required</p>
                <p className="leading-relaxed text-amber-900">
                  {privilegedKeyRejected
                    ? "Sign-in is not configured correctly for this workspace. Please contact your administrator."
                    : "Sign-in is not configured for this workspace yet. Please contact your administrator if you need access."}
                </p>
                {!isProduction && missingKeys.length > 0 && (
                  <p className="font-mono text-[11px] text-amber-900">
                    Missing variables: {missingKeys.join(", ")}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {showSessionExpired && (
          <div
            role="status"
            className="rounded-md border border-amber-300 bg-amber-50/80 p-3 text-xs text-amber-950"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle
                className="mt-0.5 size-4 shrink-0 text-amber-800"
                aria-hidden="true"
              />
              <p>
                Your session expired or could not be verified. Please sign in again to
                continue.
              </p>
            </div>
          </div>
        )}

        {state.error && (
          <div
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
          >
            {state.error}
          </div>
        )}

        <form action={formAction} className="space-y-4">
          <input type="hidden" name="next" value={nextPath} />

          <div className="space-y-1.5">
            <Label htmlFor="login-email">Work email</Label>
            <Input
              id="login-email"
              name="email"
              type="email"
              autoComplete="email"
              required
              disabled={setupRequired || isPending}
              placeholder="name@company.example"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="login-password">Password</Label>
            <Input
              id="login-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              disabled={setupRequired || isPending}
            />
          </div>

          <Button type="submit" className="w-full" disabled={setupRequired || isPending}>
            <LockKeyhole className="size-4" aria-hidden="true" />
            <span>
              {setupRequired
                ? "Sign-In Unavailable Until Configured"
                : isPending
                  ? "Signing in..."
                  : "Sign in"}
            </span>
          </Button>
        </form>
      </CardContent>

      <CardFooter className="flex flex-col items-start gap-1 text-xs text-muted-foreground">
        <p>Access is scoped to your organization membership and assigned branches.</p>
      </CardFooter>
    </Card>
  );
}
