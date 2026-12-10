import Link from "next/link";

export default function NotFoundPage() {
  return (
    <div className="mx-auto my-12 max-w-lg rounded-xl border border-border bg-surface p-6 text-sm">
      <h1 className="text-lg font-semibold tracking-tight text-foreground">
        Page Not Found
      </h1>
      <p className="mt-1.5 leading-relaxed text-muted-foreground">
        This route does not exist in EnterprisePilot.
      </p>
      <Link
        href="/"
        className="mt-4 inline-flex h-9 items-center rounded-lg bg-primary px-3.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-[#232b34]"
      >
        Return to Overview
      </Link>
    </div>
  );
}
