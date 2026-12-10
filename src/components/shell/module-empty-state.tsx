import Link from "next/link";
import { ArrowLeft, Info } from "lucide-react";
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { NavItem } from "@/lib/navigation";
import { ROLE_LABELS, type AuthorizedContext } from "@/types/database";

export function ModuleEmptyState({
  item,
  context,
  title,
  description,
  primaryActionHref,
  primaryActionLabel,
}: {
  item: NavItem;
  context: AuthorizedContext;
  title?: string;
  description?: string;
  primaryActionHref?: string;
  primaryActionLabel?: string;
}) {
  const activeScope =
    context.activeBranchId === "all"
      ? `All Authorized Branches (${context.eligibleBranches.length})`
      : (context.eligibleBranches.find((b) => b.id === context.activeBranchId)?.name ??
        "Assigned Scope");

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {item.label}
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            {item.description}
          </p>
        </div>

        <Link
          href="/"
          className="inline-flex h-11 sm:h-9 w-fit items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-sm font-medium text-foreground transition-colors hover:bg-muted"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          <span>Back to Overview</span>
        </Link>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Info className="size-4 text-primary" aria-hidden="true" />
            <CardTitle>{title ?? "Nothing here yet"}</CardTitle>
          </div>
          <CardDescription>
            {description ??
              `Signed in as ${ROLE_LABELS[context.role]} in ${context.organization.name} (${activeScope}). Records for this section will appear here once they exist.`}
          </CardDescription>
        </CardHeader>
        <CardFooter className="flex flex-wrap items-center gap-3">
          <p className="text-xs text-muted-foreground">
            Your access is limited to your role and assigned branches.
          </p>
          {primaryActionHref && primaryActionLabel ? (
            <Link
              href={primaryActionHref}
              className="inline-flex h-11 sm:h-9 items-center rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
            >
              {primaryActionLabel}
            </Link>
          ) : null}
        </CardFooter>
      </Card>
    </div>
  );
}
