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
import { BrandMark } from "@/components/brand/logo-mark";
import { GlobalSearch } from "@/components/shell/global-search";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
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

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0];
  if (!first) return "OP";
  const last = parts[parts.length - 1];
  if (parts.length === 1 || !last) return first.slice(0, 2).toUpperCase();
  return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase();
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
      <div className="mt-2.5 flex items-center gap-1.5 rounded-md bg-raised px-2.5 py-1.5 text-xs text-foreground">
        <MapPin className="size-3.5 shrink-0 text-brand" aria-hidden="true" />
        <span className="min-w-0 truncate font-medium">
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
    <div className="mt-2.5 space-y-1.5">
      <label
        htmlFor={selectId}
        className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
      >
        <MapPin className="size-3.5 shrink-0 text-brand" aria-hidden="true" />
        <span>Active branch scope</span>
      </label>
      <Select
        id={selectId}
        value={context.activeBranchId}
        disabled={isPending}
        onChange={handleChange}
        className="text-xs"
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
      </Select>
      {errorMessage && (
        <p role="alert" className="text-xs text-negative">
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

  const primaryGroup = visibleItems.filter((item) =>
    ["overview", "inventory", "sales", "transfers", "procurement"].includes(item.id),
  );
  const governanceGroup = visibleItems.filter(
    (item) =>
      !["overview", "inventory", "sales", "transfers", "procurement"].includes(item.id),
  );

  function renderLink(item: (typeof visibleItems)[number]) {
    const Icon = NAV_ICONS[item.id];
    const active = isActivePath(pathname, item.href);
    return (
      <Link
        key={item.href}
        href={item.href}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        className={cn(
          "group relative flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm transition-colors duration-150",
          active
            ? "border border-border bg-surface font-medium text-foreground"
            : "border border-transparent font-normal text-muted-foreground hover:bg-surface/70 hover:text-foreground",
        )}
      >
        {active && (
          <span
            aria-hidden="true"
            className="absolute top-1.5 bottom-1.5 left-0.5 w-0.5 rounded-full bg-brand"
          />
        )}
        <Icon
          className={cn(
            "size-4 shrink-0 stroke-[1.6] transition-colors",
            active ? "text-brand" : "text-muted-foreground group-hover:text-foreground",
          )}
          aria-hidden="true"
        />
        <span className="truncate">{item.label}</span>
      </Link>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="px-3.5 pt-4 pb-3">
        <div className="flex items-center gap-2.5 px-1">
          <BrandMark />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold tracking-tight text-foreground">
              EnterprisePilot
            </p>
            <p className="truncate text-xs text-muted-foreground">Operations</p>
          </div>
        </div>

        <div
          aria-label="Authorized organization context"
          className="mt-4 rounded-xl border border-border bg-surface p-3 text-xs"
        >
          <div className="flex items-center gap-1.5 font-medium text-foreground">
            <Building2 className="size-3.5 shrink-0 text-brand" aria-hidden="true" />
            <span className="min-w-0 truncate" title={context.organization.name}>
              {context.organization.name}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {context.organization.currencyCode} · {context.organization.timezone}
          </p>
          <BranchContextControl context={context} idSuffix={idSuffix} />
        </div>
      </div>

      <nav
        aria-label="Primary navigation"
        className="flex-1 space-y-5 overflow-y-auto px-3.5 py-2"
      >
        <div className="space-y-0.5">
          <p className="px-2.5 pb-1 text-xs font-medium text-faint">Operations</p>
          {primaryGroup.map(renderLink)}
        </div>

        {governanceGroup.length > 0 && (
          <div className="space-y-0.5">
            <p className="px-2.5 pb-1 text-xs font-medium text-faint">
              Intelligence &amp; Governance
            </p>
            {governanceGroup.map(renderLink)}
          </div>
        )}
      </nav>

      <div className="mt-auto border-t border-border/80 px-3.5 py-3 text-xs">
        <div className="flex items-center gap-2.5">
          <div
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-surface text-xs font-semibold text-foreground"
          >
            {getInitials(context.user.fullName)}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium text-foreground">
              {context.user.fullName}
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {ROLE_LABELS[context.role]}
            </p>
          </div>
        </div>
        <div className="mt-2.5 flex items-center justify-between gap-2">
          <span
            className="min-w-0 flex-1 truncate text-xs text-faint"
            title={context.user.email}
          >
            {context.user.email}
          </span>
          <form action={signOutAction}>
            <Button
              type="submit"
              variant="ghost"
              size="xs"
              className="h-7 px-2 text-foreground"
            >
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
    <div className="flex min-h-dvh w-full overflow-x-clip bg-background text-foreground">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-primary focus:px-3.5 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground"
      >
        Skip to main content
      </a>

      <aside className="hidden w-64 shrink-0 bg-sidebar md:sticky md:top-0 md:flex md:h-dvh md:flex-col">
        <SidebarNavContent context={context} pathname={pathname} idSuffix="desktop" />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-13 items-center justify-between gap-3 border-b border-border bg-surface px-4 sm:px-6 md:border-b-0 md:bg-background md:px-4">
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
              <SheetContent side="left" className="w-72 bg-sidebar p-0">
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

            <div className="flex min-w-0 items-center gap-2 text-sm">
              <span className="truncate font-semibold text-foreground">
                {currentItem?.label ?? "EnterprisePilot"}
              </span>
              <span className="hidden text-faint sm:inline" aria-hidden="true">
                /
              </span>
              <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                {activeBranchLabel}
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <GlobalSearch />
            <Badge variant="outline" className="hidden lg:inline-flex">
              {ROLE_LABELS[context.role]}
            </Badge>
          </div>
        </header>

        <main
          id="main-content"
          className="flex-1 bg-surface px-4 py-6 sm:px-6 md:mr-2 md:mb-2 md:rounded-2xl md:border md:border-border lg:px-10 lg:py-8"
        >
          <div
            key={`${context.organization.id}:${context.activeBranchId}`}
            className="mx-auto max-w-[1220px]"
          >
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
