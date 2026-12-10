import {
  RouteAccessDenied,
  WorkspaceAccessDenied,
} from "@/components/auth/access-denied-card";
import { ModuleEmptyState } from "@/components/shell/module-empty-state";
import { requireRouteAccess } from "@/lib/auth/context";
import { getNavItemByHref } from "@/lib/navigation";

/** Per-module first-use guidance shown while a module has no records yet. */
const MODULE_GUIDANCE: Record<
  string,
  {
    title: string;
    description: string;
    primaryActionHref: string;
    primaryActionLabel: string;
  }
> = {
  "/inventory": {
    title: "No stock records yet",
    description:
      "Add products and receive stock to see balances, low-stock alerts, and days of cover here.",
    primaryActionHref: "/inventory",
    primaryActionLabel: "Open inventory",
  },
  "/sales": {
    title: "No sales yet",
    description:
      "Completed checkouts and returns appear here and feed the sales reports on the Overview.",
    primaryActionHref: "/sales",
    primaryActionLabel: "Open sales",
  },
  "/transfers": {
    title: "No transfers yet",
    description:
      "Create a transfer to move stock between branches; it will track through approval, dispatch, and receipt here.",
    primaryActionHref: "/transfers",
    primaryActionLabel: "Open transfers",
  },
  "/procurement": {
    title: "No purchase orders yet",
    description:
      "Approved purchase orders and goods receipts appear here once you order from a supplier.",
    primaryActionHref: "/procurement",
    primaryActionLabel: "Open procurement",
  },
  "/approvals": {
    title: "Nothing awaiting approval",
    description:
      "Agent-proposed transfers and purchase orders appear here for review. Nothing executes without your approval.",
    primaryActionHref: "/approvals",
    primaryActionLabel: "Open approvals",
  },
};

export async function GuardedModulePage({
  href,
  requiredSummary,
}: {
  href: string;
  requiredSummary: string;
}) {
  const item = getNavItemByHref(href);
  const access = await requireRouteAccess(href);

  if (!access.allowed) {
    if (access.reason === "forbidden_role") {
      return (
        <RouteAccessDenied
          routeLabel={item.label}
          role={access.context.role}
          requiredSummary={requiredSummary}
        />
      );
    }
    return (
      <WorkspaceAccessDenied
        userEmail={access.userEmail}
        reason={access.reason}
        fullHeight={false}
      />
    );
  }

  const guidance = MODULE_GUIDANCE[href];
  return (
    <ModuleEmptyState
      item={item}
      context={access.context}
      title={guidance?.title}
      description={guidance?.description}
      primaryActionHref={guidance?.primaryActionHref}
      primaryActionLabel={guidance?.primaryActionLabel}
    />
  );
}
