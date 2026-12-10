import { IntelligenceWorkspace } from "@/components/intelligence/intelligence-workspace";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { requireAuthorizedContext } from "@/lib/auth/context";

export const dynamic = "force-dynamic";

export default async function IntelligencePage() {
  const auth = await requireAuthorizedContext({ capability: "ai:qa" });
  if (!auth.ok) {
    return (
      <div className="space-y-6">
        <Card className="border-destructive/30">
          <CardHeader>
            <CardTitle>Intelligence unavailable</CardTitle>
          </CardHeader>
          <CardContent role="alert">
            <p className="text-sm">{auth.error.message}</p>
            <p className="mt-2 text-xs text-muted-foreground">Code: {auth.error.code}</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const { context } = auth;
  const branches = context.eligibleBranches.map((branch) => ({
    id: branch.id,
    label: `${branch.code} — ${branch.name}`,
  }));

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">
          Intelligence &amp; Bounded AI
        </h1>
        <p className="text-sm text-muted-foreground">
          {context.organization.name} · {context.organization.timezone}
        </p>
      </header>
      <IntelligenceWorkspace branches={branches} role={context.role} />
    </div>
  );
}
