"use server";

import { createServerSupabaseClient } from "@/lib/supabase/server";
import { z } from "zod";

export type Notice = {
  id: string;
  request_id: string | null;
  kind: string;
  created_at: string;
  is_read: boolean;
  unread: number;
};

export async function loadInbox(): Promise<Notice[] | null> {
  const db = await createServerSupabaseClient();
  const { data, error } = await db.rpc("my_inbox");
  return error ? null : data;
}

export async function markRead(ids: string[]) {
  const parsed = z.array(z.string().uuid()).min(1).max(30).safeParse(ids);
  if (!parsed.success) return false;
  const db = await createServerSupabaseClient();
  const { error } = await db.rpc("read_inbox", { p_ids: parsed.data });
  return !error;
}
