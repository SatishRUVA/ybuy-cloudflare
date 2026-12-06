import { AppConfigSchema, type AppConfig } from "./schemas/config";
import { parseSupportSchedule, type SupportSchedule } from "@/lib/help/support-hours";

let loggedInvalidSupportSchedule = false;

/** Platform configuration (auth providers, legal version, feature flags, upload limits) from `GET /api/config`. */
export async function getAppConfig(): Promise<AppConfig & { support: AppConfig["support"] & { schedule: SupportSchedule | null } }> {
  const res = await fetch("/api/config");
  if (!res.ok) throw new Error(`config ${res.status}`);
  const config = AppConfigSchema.parse(await res.json());
  const schedule = parseSupportSchedule(config.support);
  if (!schedule.success && !loggedInvalidSupportSchedule) {
    console.error("[config] Invalid support schedule; support is closed.");
    loggedInvalidSupportSchedule = true;
  }
  return { ...config, support: { ...config.support, schedule: schedule.success ? schedule.data : null } };
}
