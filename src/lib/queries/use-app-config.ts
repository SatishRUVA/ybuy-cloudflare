"use client";

import { useQuery } from "@tanstack/react-query";
import { getAppConfig } from "@/lib/api/config";
import { queryKeys } from "./keys";

export function useAppConfig() {
  return useQuery({ queryKey: queryKeys.appConfig, queryFn: getAppConfig, staleTime: Infinity });
}
