import Link from "next/link";

export default function NotFoundPage() {
  return (
    <div className="mx-auto my-12 max-w-lg rounded-lg border border-border bg-card p-6 text-sm">
      <h1 className="text-lg font-semibold text-foreground">Page Not Found</h1>
      <p className="mt-1.5 text-muted-foreground">
        This route does not exist in EnterprisePilot.
      </p>
      <Link
        href="/"
        className="mt-4 inline-flex items-center rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90"
      >
        Return to Overview
      </Link>
    </div>
  );
}
