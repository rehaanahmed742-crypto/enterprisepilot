"use client";

import * as React from "react";
import { AlertTriangle, LockKeyhole, ShieldAlert } from "lucide-react";
import { signInAction, type SignInFormState } from "@/app/actions/auth";
import { BrandMark } from "@/components/brand/logo-mark";
import { Button } from "@/components/ui/button";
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
    <div className="grid min-h-dvh lg:grid-cols-[1.08fr_1fr]">
      {/* Architectural editorial brand column (strictly non-focusable so first Tab hits Work email) */}
      <div className="relative hidden flex-col justify-between overflow-hidden bg-[#0e1921] p-10 text-white lg:flex xl:p-14">
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 size-full opacity-[0.07]"
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <pattern
              id="ep-login-grid"
              width="36"
              height="36"
              patternUnits="userSpaceOnUse"
            >
              <path d="M 36 0 L 0 0 0 36" fill="none" stroke="#ffffff" strokeWidth="1" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#ep-login-grid)" />
        </svg>

        <div className="relative flex items-center gap-3">
          <BrandMark inverted className="size-9" />
          <div>
            <p className="text-sm font-semibold tracking-tight text-white">
              EnterprisePilot
            </p>
            <p className="text-xs text-[#9eb2c0]">Multi-Branch Operations Workbench</p>
          </div>
        </div>

        <div className="relative max-w-lg space-y-8">
          <div className="space-y-4">
            <h2 className="text-3xl leading-[1.12] font-semibold tracking-[-0.025em] text-white xl:text-4xl">
              Inventory, transfers, procurement, and sales under one ledger.
            </h2>
            <p className="text-sm leading-relaxed text-[#b4c5d1]">
              Deterministic stock accounting paired with bounded operational analysis and
              four-eyes execution approvals across every branch.
            </p>
          </div>

          <dl className="grid grid-cols-3 gap-5 border-t border-white/12 pt-6 text-xs">
            <div className="space-y-1">
              <dt className="text-[#94aab8]">Stock accounting</dt>
              <dd className="font-medium text-white">Append-only ledger</dd>
            </div>
            <div className="space-y-1">
              <dt className="text-[#94aab8]">Governance</dt>
              <dd className="font-medium text-white">Four-eyes approvals</dd>
            </div>
            <div className="space-y-1">
              <dt className="text-[#94aab8]">Branch scope</dt>
              <dd className="font-medium text-white">Role &amp; org isolation</dd>
            </div>
          </dl>
        </div>

        <p className="relative text-xs text-[#8fa4b3]">
          Internal operations console · Provisioned tenant access
        </p>
      </div>

      {/* Sign-in workspace surface */}
      <div className="flex flex-col justify-between bg-surface px-5 py-8 sm:px-10 lg:px-14 lg:py-12">
        <div className="flex items-center gap-2.5 lg:hidden">
          <BrandMark />
          <div>
            <p className="text-sm font-semibold tracking-tight text-foreground">
              EnterprisePilot
            </p>
            <p className="text-xs text-muted-foreground">Operations Workbench</p>
          </div>
        </div>

        <div className="mx-auto my-auto w-full max-w-[400px] py-8">
          <div className="space-y-2">
            <h1 className="text-2xl font-semibold tracking-[-0.02em] text-foreground">
              Sign in to EnterprisePilot
            </h1>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Provisioned organization accounts only (no public registration)
            </p>
          </div>

          <div className="mt-6 space-y-4">
            {setupRequired && (
              <div
                role="alert"
                className="rounded-lg border border-warning-border bg-warning-bg p-3.5 text-xs text-warning"
              >
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <div className="space-y-1.5">
                    <p className="font-semibold">Supabase Setup Required</p>
                    <p className="leading-relaxed">
                      {privilegedKeyRejected
                        ? "Sign-in is not configured correctly for this workspace. Please contact your administrator."
                        : "Sign-in is not configured for this workspace yet. Please contact your administrator if you need access."}
                    </p>
                    {!isProduction && missingKeys.length > 0 && (
                      <p className="font-mono text-xs">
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
                className="rounded-lg border border-warning-border bg-warning-bg p-3 text-xs text-warning"
              >
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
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
                className="rounded-lg border border-negative-border bg-negative-bg p-3 text-xs text-negative"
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
                  className="h-11 sm:h-10"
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
                  className="h-11 sm:h-10"
                />
              </div>

              <Button
                type="submit"
                className="h-11 w-full sm:h-10"
                disabled={setupRequired || isPending}
              >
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
          </div>

          <p className="mt-6 border-t border-rule pt-4 text-xs leading-relaxed text-muted-foreground">
            Access is scoped to your organization membership and assigned branches.
          </p>
        </div>

        <div className="hidden lg:block" />
      </div>
    </div>
  );
}
