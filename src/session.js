import { supabase } from "./supabase.js";

export async function getSession() {
  return supabase;
}

export async function recordSession(mode, username) {
  const { error } = await supabase.from("twitter_sessions").upsert({
    id: 1,
    mode,
    username,
    verified_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  if (error) console.error("[db] could not save session record:", error.message);
}

export async function readSession() {
  const { data, error } = await supabase.from("twitter_sessions").select("*").eq("id", 1).maybeSingle();
  if (error) {
    console.error("[db] could not read session record:", error.message);
    return null;
  }
  return data;
}
