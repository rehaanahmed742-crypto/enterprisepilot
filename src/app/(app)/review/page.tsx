import { DailyReviewPanel } from "@/components/review/daily-review-panel";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { requireAuthorizedContext } from "@/lib/auth/context";

export const dynamic = "force-dynamic";

export default async function ReviewPage() {
  const auth = await requireAuthorizedContext({ capability: "reports:view" });
  if (!auth.ok) {
    return (
      <div className="space-y-6">
        <Card className="border-destructive/30">
          <CardHeader>
            <CardTitle>Daily review unavailable</CardTitle>
          </CardHeader>
          <CardContent role="alert">
            <p className="text-sm">{auth.error.message}</p>
            <p className="mt-2 text-xs text-muted-foreground">Code: {auth.error.code}</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Daily review</h1>
        <p className="text-sm text-muted-foreground">
          {auth.context.organization.name} · {auth.context.organization.timezone}
        </p>
      </header>
      <DailyReviewPanel />
    </div>
  );
}
