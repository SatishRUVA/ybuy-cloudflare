import { AppConfigSchema, type AppConfig } from "./schemas/config";

/** Platform configuration (auth providers, legal version, feature flags, upload limits) from `GET /api/config`. */
export async function getAppConfig(): Promise<AppConfig> {
  const res = await fetch("/api/config");
  if (!res.ok) throw new Error(`config ${res.status}`);
  return AppConfigSchema.parse(await res.json());
}
