import type { SupabaseClient } from "@supabase/supabase-js";
import { hasCapability } from "@/lib/auth/permissions";
import type { AuthorizedContext, Database } from "@/types/database";
import type { RecentKind } from "@/lib/recents";

export interface SearchResultItem {
  kind: RecentKind;
  id: string;
  title: string;
  subtitle: string;
  href: string;
}

export interface WorkspaceSearchResults {
  results: SearchResultItem[];
}

function escapeIlikePattern(raw: string): string {
  return raw.replace(/[%_\\,]/g, (ch) => `\\${ch}`);
}

function branchInScope(context: AuthorizedContext, branchId: string): boolean {
  if (context.activeBranchId === "all") {
    return context.eligibleBranches.some((b) => b.id === branchId);
  }
  return context.activeBranchId === branchId;
}

/**
 * Org-scoped workspace search. Products/suppliers use ilike on text columns;
 * orders/transfers/proposals have no text column, so recent rows are fetched
 * (limit 10, org-scoped) and matched in JS on id/status, then branch-filtered.
 * Column lists are explicit — never select all.
 */
export async function searchWorkspace(
  supabase: SupabaseClient<Database>,
  context: AuthorizedContext,
  rawQuery: string,
): Promise<WorkspaceSearchResults> {
  const query = rawQuery.trim();
  if (query.length < 2) return { results: [] };
  const orgId = context.organization.id;
  const pattern = escapeIlikePattern(query);
  const needle = query.toLowerCase();
  const results: SearchResultItem[] = [];

  if (hasCapability(context.role, "catalog:view")) {
    const { data } = await supabase
      .from("products")
      .select("id, sku, name, is_active")
      .eq("organization_id", orgId)
      .or(`sku.ilike.%${pattern}%,name.ilike.%${pattern}%`)
      .limit(5);
    for (const row of data ?? []) {
      results.push({
        kind: "product",
        id: row.id,
        title: `${row.sku} — ${row.name}`,
        subtitle: row.is_active ? "Active product" : "Inactive product",
        href: "/inventory",
      });
    }
  }

  if (hasCapability(context.role, "procurement:view")) {
    const { data } = await supabase
      .from("suppliers")
      .select("id, code, name, lead_time_days, is_active")
      .eq("organization_id", orgId)
      .or(`code.ilike.%${pattern}%,name.ilike.%${pattern}%`)
      .limit(5);
    for (const row of data ?? []) {
      results.push({
        kind: "supplier",
        id: row.id,
        title: `${row.code} — ${row.name}`,
        subtitle: `Lead time ${row.lead_time_days} days${row.is_active ? "" : " · inactive"}`,
        href: "/procurement",
      });
    }

    const { data: orders } = await supabase
      .from("purchase_orders")
      .select("id, status, destination_branch_id, total_minor, currency_code")
      .eq("organization_id", orgId)
      .order("created_at", { ascending: false })
      .limit(10);
    for (const row of (orders ?? [])
      .filter(
        (o) =>
          branchInScope(context, o.destination_branch_id) &&
          (o.id.toLowerCase().includes(needle) ||
            o.status.toLowerCase().includes(needle)),
      )
      .slice(0, 5)) {
      results.push({
        kind: "purchase_order",
        id: row.id,
        title: `Purchase order ${row.id.slice(0, 8)}`,
        subtitle: `${row.status} · ${row.total_minor} (${row.currency_code})`,
        href: "/procurement",
      });
    }
  }

  if (hasCapability(context.role, "transfers:view")) {
    const { data } = await supabase
      .from("transfers")
      .select("id, status, source_branch_id, destination_branch_id")
      .eq("organization_id", orgId)
      .order("created_at", { ascending: false })
      .limit(10);
    for (const row of (data ?? [])
      .filter(
        (t) =>
          (branchInScope(context, t.source_branch_id) ||
            branchInScope(context, t.destination_branch_id)) &&
          (t.id.toLowerCase().includes(needle) ||
            t.status.toLowerCase().includes(needle)),
      )
      .slice(0, 5)) {
      results.push({
        kind: "transfer",
        id: row.id,
        title: `Transfer ${row.id.slice(0, 8)}`,
        subtitle: row.status,
        href: "/transfers",
      });
    }
  }

  if (hasCapability(context.role, "proposals:view")) {
    const { data } = await supabase
      .from("proposals")
      .select("id, proposal_type, status, target_branch_id")
      .eq("organization_id", orgId)
      .order("created_at", { ascending: false })
      .limit(10);
    for (const row of (data ?? [])
      .filter(
        (p) =>
          branchInScope(context, p.target_branch_id) &&
          (p.id.toLowerCase().includes(needle) ||
            p.status.toLowerCase().includes(needle) ||
            p.proposal_type.toLowerCase().includes(needle)),
      )
      .slice(0, 5)) {
      results.push({
        kind: "proposal",
        id: row.id,
        title: `Proposal ${row.id.slice(0, 8)}`,
        subtitle: `${row.proposal_type} · ${row.status}`,
        href: "/approvals",
      });
    }
  }

  return { results: results.slice(0, 20) };
}
