import { IntelligenceWorkspace } from "@/components/intelligence/intelligence-workspace";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { requireAuthorizedContext } from "@/lib/auth/context";

export const dynamic = "force-dynamic";

export default async function IntelligencePage() {
  const auth = await requireAuthorizedContext({ capability: "ai:qa" });
  if (!auth.ok) {
    return (
      <div className="space-y-6">
        <Card className="border-negative-border">
          <CardHeader>
            <CardTitle className="text-negative">Intelligence unavailable</CardTitle>
          </CardHeader>
          <CardContent role="alert">
            <p className="text-sm text-foreground">{auth.error.message}</p>
            <p className="mt-2 font-mono text-xs text-muted-foreground">
              Code: {auth.error.code}
            </p>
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
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          Intelligence &amp; Bounded AI
        </h1>
        <p className="text-sm text-muted-foreground">
          {context.organization.name} · {context.organization.timezone} · Report-grounded
          operational Q&amp;A
        </p>
      </header>
      <IntelligenceWorkspace branches={branches} role={context.role} />
    </div>
  );
}
