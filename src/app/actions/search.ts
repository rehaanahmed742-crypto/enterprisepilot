"use server";

import { requireAuthorizedContext } from "@/lib/auth/context";
import { searchWorkspace, type WorkspaceSearchResults } from "@/lib/services/search";
import type { ActionResult } from "@/types/database";

export type { WorkspaceSearchResults };

export async function searchAction(
  rawQuery: string,
): Promise<ActionResult<WorkspaceSearchResults>> {
  const query = typeof rawQuery === "string" ? rawQuery.trim() : "";
  if (query.length < 2 || query.length > 80) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Enter between 2 and 80 characters to search.",
      },
    };
  }
  const access = await requireAuthorizedContext({ capability: "org:view" });
  if (!access.ok) return access;
  const data = await searchWorkspace(access.supabase, access.context, query);
  return { ok: true, data };
}
