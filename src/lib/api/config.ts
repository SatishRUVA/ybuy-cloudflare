import { AppConfigSchema, type AppConfig } from "./schemas/config";
import { appConfigFixture } from "@/lib/fixtures/config";

/** Platform configuration (auth providers, legal versions, feature flags, upload limits). */
export async function getAppConfig(): Promise<AppConfig> {
  // TODO(api-gaps#config): fetch from the backend once the endpoint exists.
  return AppConfigSchema.parse(appConfigFixture);
}
