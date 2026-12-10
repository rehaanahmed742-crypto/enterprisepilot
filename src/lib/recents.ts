export type RecentKind =
  "product" | "supplier" | "purchase_order" | "transfer" | "proposal";

export interface RecentItem {
  kind: RecentKind;
  id: string;
  title: string;
  href: string;
}

export const RECENTS_STORAGE_KEY = "enterprisepilot.recents.v1";
const MAX_RECENTS = 5;
const KINDS: RecentKind[] = [
  "product",
  "supplier",
  "purchase_order",
  "transfer",
  "proposal",
];

/** Dedupe by kind+id, newest first, capped. Pure — storage stays in the UI. */
export function pushRecent(list: readonly RecentItem[], item: RecentItem): RecentItem[] {
  const rest = list.filter((r) => !(r.kind === item.kind && r.id === item.id));
  return [item, ...rest].slice(0, MAX_RECENTS);
}

export function parseRecents(raw: string | null): RecentItem[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (r): r is RecentItem =>
          typeof r === "object" &&
          r !== null &&
          KINDS.includes((r as RecentItem).kind) &&
          typeof (r as RecentItem).id === "string" &&
          typeof (r as RecentItem).title === "string" &&
          typeof (r as RecentItem).href === "string",
      )
      .slice(0, MAX_RECENTS);
  } catch {
    return [];
  }
}
