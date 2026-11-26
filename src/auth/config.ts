export interface AuthConfig {
  databaseUrl: string;
  port: number;
  sessionTtlHours: number;
  secureCookie: boolean;
}

function positiveInteger(name: string, value: string | undefined, fallback: number): number {
  if (!value?.trim()) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} debe ser un entero positivo`);
  }
  return parsed;
}

function booleanValue(name: string, value: string | undefined, fallback: boolean): boolean {
  if (!value?.trim()) return fallback;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} debe ser true o false`);
}

export function readAuthConfig(environment: NodeJS.ProcessEnv = process.env): AuthConfig {
  const databaseUrl = environment.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error("Falta la variable de entorno DATABASE_URL");
  return {
    databaseUrl,
    port: positiveInteger("PORT", environment.PORT, 3000),
    sessionTtlHours: positiveInteger(
      "AUTH_SESSION_TTL_HOURS",
      environment.AUTH_SESSION_TTL_HOURS,
      8,
    ),
    secureCookie: booleanValue(
      "AUTH_COOKIE_SECURE",
      environment.AUTH_COOKIE_SECURE,
      environment.NODE_ENV === "production",
    ),
  };
}
