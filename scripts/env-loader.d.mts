export function loadRunnerEnvFile(baseDir?: string): {
  loaded: boolean;
  envPath: string;
};

export function isPlaceholderValue(value: string | undefined): boolean;

export function classifySupabaseKey(
  rawKey: string | undefined,
): "public" | "privileged" | "invalid";

export function resolvePublicSupabaseKey(
  env?: Record<string, string | undefined>,
): string | undefined;

export function resolveServiceRoleKey(
  env?: Record<string, string | undefined>,
): string | undefined;

export function extractSupabaseProjectRef(supabaseUrl: string | undefined): string | null;

export function inspectDbUrlMetadata(dbUrl: string | undefined):
  | { valid: false; reason: string }
  | {
      valid: true;
      host: string;
      port: string;
      database: string;
      isLocalHost: boolean;
      isTransactionPooler: boolean;
      projectRef: string | null;
    };

export function validateDevelopmentTargetGuard(options?: {
  requireDbUrl?: boolean;
  requireServiceRole?: boolean;
}): {
  targetEnv: string;
  supabaseUrlHost: string;
  apiProjectRef: string | null;
  dbMeta: unknown;
};
