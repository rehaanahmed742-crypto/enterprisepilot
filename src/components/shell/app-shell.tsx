"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowLeftRight,
  Boxes,
  Building2,
  ClipboardCheck,
  ClipboardList,
  History,
  LayoutGrid,
  LogOut,
  MapPin,
  Menu,
  ReceiptText,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { setActiveBranchAction, signOutAction } from "@/app/actions/auth";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { GlobalSearch } from "@/components/shell/global-search";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { canAccessRoute } from "@/lib/auth/permissions";
import { PRIMARY_NAV_ITEMS, type NavIconKey } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { ROLE_LABELS, type AuthorizedContext } from "@/types/database";

const NAV_ICONS: Record<NavIconKey, React.ComponentType<{ className?: string }>> = {
  overview: LayoutGrid,
  inventory: Boxes,
  transfers: ArrowLeftRight,
  procurement: ClipboardList,
  sales: ReceiptText,
  intelligence: Sparkles,
  approvals: ShieldCheck,
  activity: History,
  review: ClipboardCheck,
  settings: SlidersHorizontal,
};

function isActivePath(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function getActiveBranchLabel(context: AuthorizedContext): string {
  if (context.activeBranchId === "all") {
    return `All Authorized Branches (${context.eligibleBranches.length})`;
  }
  const match = context.eligibleBranches.find(
    (branch) => branch.id === context.activeBranchId,
  );
  return match ? `${match.code} · ${match.name}` : "No Active Branch";
}

function BranchContextControl({
  context,
  idSuffix,
}: {
  context: AuthorizedContext;
  idSuffix: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = React.useTransition();
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  if (context.eligibleBranches.length <= 1) {
    const singleBranch = context.eligibleBranches[0];
    return (
      <div className="mt-2 flex items-center gap-1.5 rounded border border-border/80 bg-background/80 px-2 py-1.5 text-[11px] text-foreground">
        <MapPin className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
        <span className="truncate font-medium">
          {singleBranch
            ? `${singleBranch.code} · ${singleBranch.name}`
            : "Org-wide scope"}
        </span>
      </div>
    );
  }

  const selectId = `branch-scope-select-${idSuffix}`;

  function handleChange(event: React.ChangeEvent<HTMLSelectElement>) {
    const nextBranchId = event.target.value;
    setErrorMessage(null);
    startTransition(async () => {
      const result = await setActiveBranchAction(nextBranchId);
      if (!result.ok) {
        setErrorMessage(result.error.message);
        if (result.error.code === "UNAUTHENTICATED") {
          router.replace("/login?reason=session_expired");
        }
        return;
      }
      router.refresh();
    });
  }

  return (
    <div className="mt-2 space-y-1.5">
      <label
        htmlFor={selectId}
        className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground"
      >
        <MapPin className="size-3 shrink-0" aria-hidden="true" />
        <span>Active branch scope</span>
      </label>
      <select
        id={selectId}
        value={context.activeBranchId}
        disabled={isPending}
        onChange={handleChange}
        className="h-11 sm:h-9 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60"
      >
        {context.canSelectAllBranches && (
          <option value="all">
            All Authorized Branches ({context.eligibleBranches.length})
          </option>
        )}
        {context.eligibleBranches.map((branch) => (
          <option key={branch.id} value={branch.id}>
            {branch.code} · {branch.name}
          </option>
        ))}
      </select>
      {errorMessage && (
        <p role="alert" className="text-[11px] text-destructive">
          {errorMessage}
        </p>
      )}
    </div>
  );
}

function SidebarNavContent({
  context,
  pathname,
  idSuffix,
  onNavigate,
}: {
  context: AuthorizedContext;
  pathname: string;
  idSuffix: string;
  onNavigate?: () => void;
}) {
  const visibleItems = PRIMARY_NAV_ITEMS.filter((item) =>
    canAccessRoute(context.role, item.href),
  );

  return (
    <div className="flex h-full flex-col">
      <div className="px-4 py-4">
        <div className="flex items-center gap-2.5">
          <div
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary text-xs font-semibold tracking-tight text-primary-foreground"
          >
            EP
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold tracking-tight text-foreground">
              EnterprisePilot
            </p>
            <p className="truncate text-xs text-muted-foreground">Operations Workbench</p>
          </div>
        </div>

        <div
          aria-label="Authorized organization context"
          className="mt-4 rounded-md border border-border bg-muted/60 px-3 py-2.5 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-foreground">
              <Building2 className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
              <span className="truncate">{context.organization.name}</span>
            </span>
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {context.organization.currencyCode} · {context.organization.timezone}
          </p>
          <BranchContextControl context={context} idSuffix={idSuffix} />
        </div>
      </div>

      <Separator />

      <nav aria-label="Primary navigation" className="flex-1 space-y-1 px-2.5 py-3">
        {visibleItems.map((item) => {
          const Icon = NAV_ICONS[item.id];
          const active = isActivePath(pathname, item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm font-medium transition-colors",
                active
                  ? "bg-sidebar-accent text-sidebar-accent-foreground ring-1 ring-primary/20"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <Icon className="size-4 shrink-0" aria-hidden="true" />
              <span className="truncate">{item.label}</span>
            </Link>
          );
        })}
      </nav>

      <Separator />

      <div className="space-y-2.5 px-4 py-3 text-xs">
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">{context.user.fullName}</p>
          <p className="truncate text-[11px] text-muted-foreground">
            {context.user.email}
          </p>
        </div>
        <div className="flex items-center justify-between gap-2">
          <Badge variant="outline" className="text-[11px]">
            {ROLE_LABELS[context.role]}
          </Badge>
          <form action={signOutAction}>
            <Button type="submit" variant="ghost" size="xs" className="h-7 px-2">
              <LogOut className="size-3.5" aria-hidden="true" />
              <span>Sign out</span>
            </Button>
          </form>
        </div>
      </div>
    </div>
  );
}

export function AppShell({
  context,
  children,
}: {
  context: AuthorizedContext;
  children: React.ReactNode;
}) {
  const pathname = usePathname() || "/";
  const [mobileOpen, setMobileOpen] = React.useState(false);

  const currentItem =
    PRIMARY_NAV_ITEMS.find((item) => isActivePath(pathname, item.href)) ??
    PRIMARY_NAV_ITEMS[0];

  const activeBranchLabel = getActiveBranchLabel(context);

  return (
    <div className="flex min-h-screen w-full bg-background text-foreground">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground"
      >
        Skip to main content
      </a>

      <aside className="hidden w-64 shrink-0 border-r border-sidebar-border bg-sidebar md:flex md:flex-col">
        <SidebarNavContent context={context} pathname={pathname} idSuffix="desktop" />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-border bg-card/95 px-4 backdrop-blur-xs sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
              <SheetTrigger
                render={
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="md:hidden"
                    aria-label="Open navigation menu"
                    aria-expanded={mobileOpen}
                  />
                }
              >
                <Menu className="size-4" aria-hidden="true" />
              </SheetTrigger>
              <SheetContent side="left" className="w-72 p-0">
                <SheetHeader className="sr-only">
                  <SheetTitle>EnterprisePilot navigation</SheetTitle>
                  <SheetDescription>
                    Navigate between authorized operational modules.
                  </SheetDescription>
                </SheetHeader>
                <SidebarNavContent
                  context={context}
                  pathname={pathname}
                  idSuffix="mobile"
                  onNavigate={() => setMobileOpen(false)}
                />
              </SheetContent>
            </Sheet>

            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-foreground">
                {currentItem?.label ?? "EnterprisePilot"}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <GlobalSearch />
            <Badge variant="outline" className="hidden sm:inline-flex">
              {activeBranchLabel}
            </Badge>
            <Badge variant="secondary">{ROLE_LABELS[context.role]}</Badge>
          </div>
        </header>

        <main id="main-content" className="flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <div
            key={`${context.organization.id}:${context.activeBranchId}`}
            className="mx-auto max-w-6xl"
          >
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
