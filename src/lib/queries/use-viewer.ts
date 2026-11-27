"use client";

import { useQuery } from "@tanstack/react-query";
import { getViewer } from "@/lib/api/viewer";
import { queryKeys } from "./keys";

export function useViewer() {
  return useQuery({ queryKey: queryKeys.viewer, queryFn: getViewer, staleTime: 30_000 });
}
