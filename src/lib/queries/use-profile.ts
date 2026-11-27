"use client";

import { useQuery } from "@tanstack/react-query";
import { getAuthUser } from "@/lib/api/auth";
import { getMyProfile } from "@/lib/api/profile";
import { queryKeys } from "./keys";

export function useMyProfile() {
  return useQuery({ queryKey: queryKeys.myProfile, queryFn: getMyProfile, retry: 1 });
}

export function useAuthUser() {
  return useQuery({ queryKey: queryKeys.authUser, queryFn: getAuthUser, retry: 1 });
}
