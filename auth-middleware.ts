import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

const RARITY_WEIGHTS = { common: 70, rare: 50, ultra: 30, impossible: 10 } as const;
export type Rarity = keyof typeof RARITY_WEIGHTS;

const SIGN_SECONDS = 60 * 60;

async function signPaths(supabase: any, paths: string[]) {
  const unique = Array.from(new Set(paths.filter(Boolean)));
  if (unique.length === 0) return {} as Record<string, string>;
  const { data } = await supabase.storage.from("photocards").createSignedUrls(unique, SIGN_SECONDS);
  const map: Record<string, string> = {};
  (data ?? []).forEach((d: any) => {
    if (d.path && d.signedUrl) map[d.path] = d.signedUrl;
  });
  return map;
}

export const me = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const [{ data: profile }, { data: roles }] = await Promise.all([
      supabase.from("profiles").select("*").eq("user_id", userId).maybeSingle(),
      supabase.from("user_roles").select("role").eq("user_id", userId),
    ]);
    const isAdmin = (roles ?? []).some((r: any) => r.role === "admin");
    let avatar_signed: string | null = null;
    if (profile?.avatar_url && profile.avatar_url.startsWith("avatars/")) {
      const map = await signPaths(supabase, [profile.avatar_url]);
      avatar_signed = map[profile.avatar_url] ?? null;
    } else if (profile?.avatar_url) {
      avatar_signed = profile.avatar_url;
    }
    return { profile, isAdmin, avatar_signed };
  });

export const listCards = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase } = context;
    const { data, error } = await supabase.from("cards").select("*").order("created_at", { ascending: false });
    if (error) throw error;
    const urls = await signPaths(supabase, (data ?? []).map((c: any) => c.image_path));
    return (data ?? []).map((c: any) => ({ ...c, signed_url: urls[c.image_path] ?? null }));
  });

export const myOwnedCards = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const { data, error } = await supabase
      .from("owned_cards")
      .select("*, card:cards(*)")
      .eq("user_id", userId)
      .order("owned_at", { ascending: false });
    if (error) throw error;
    const urls = await signPaths(supabase, (data ?? []).map((c: any) => c.card?.image_path).filter(Boolean));
    return (data ?? []).map((o: any) => ({
      ...o,
      card: o.card ? { ...o.card, signed_url: urls[o.card.image_path] ?? null } : null,
    }));
  });

export const myBinders = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const { data } = await supabase.from("binders").select("*").eq("user_id", userId).order("created_at");
    return data ?? [];
  });

const COOLDOWN_MS = 2 * 60 * 60 * 1000;

export const pullCard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const { data: profile } = await supabase.from("profiles").select("*").eq("user_id", userId).maybeSingle();
    if (!profile) throw new Error("No profile");
    const now = Date.now();
    const lastMs = profile.last_spin ? new Date(profile.last_spin).getTime() : 0;
    const chickens = profile.chickens ?? 0;
    const cooldownLeft = Math.max(0, COOLDOWN_MS - (now - lastMs));
    if (chickens <= 0 && cooldownLeft > 0) {
      return { error: "cooldown" as const, secondsLeft: Math.ceil(cooldownLeft / 1000) };
    }
    const { data: cards } = await supabase.from("cards").select("*").eq("active", true);
    if (!cards || cards.length === 0) return { error: "empty" as const };
    const weighted = cards.map((c: any) => ({ c, w: RARITY_WEIGHTS[c.rarity as Rarity] ?? 10 }));
    const total = weighted.reduce((s: number, x: any) => s + x.w, 0);
    let r = Math.random() * total;
    let chosen = weighted[0].c;
    for (const x of weighted) {
      r -= x.w;
      if (r <= 0) { chosen = x.c; break; }
    }
    const { data: firstBinder } = await supabase.from("binders").select("id").eq("user_id", userId).order("created_at").limit(1).maybeSingle();
    const { data: existing } = await supabase.from("owned_cards").select("id").eq("user_id", userId).eq("card_id", chosen.id).limit(1);
    const isDupe = (existing?.length ?? 0) > 0;
    const { data: ownedRow } = await supabase.from("owned_cards").insert({
      user_id: userId,
      card_id: chosen.id,
      binder_id: firstBinder?.id ?? null,
      is_new: !isDupe,
    }).select().single();
    const patch: any = {};
    if (chickens > 0) patch.chickens = chickens - 1;
    else patch.last_spin = new Date().toISOString();
    await supabase.from("profiles").update(patch).eq("user_id", userId);
    const urls = await signPaths(supabase, [chosen.image_path]);
    return { card: { ...chosen, signed_url: urls[chosen.image_path] ?? null }, owned: ownedRow, isDupe };
  });

export const dailyCheckIn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const { data: profile } = await supabase.from("profiles").select("*").eq("user_id", userId).maybeSingle();
    if (!profile) throw new Error("No profile");
    const today = new Date().toISOString().slice(0, 10);
    if (profile.last_check_in === today) return { alreadyDone: true as const, streak: profile.check_in_streak };
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const streak = profile.last_check_in === yesterday ? profile.check_in_streak + 1 : 1;
    await supabase.from("profiles").update({
      chickens: (profile.chickens ?? 0) + 1,
      last_check_in: today,
      check_in_streak: streak,
    }).eq("user_id", userId);
    return { got: 1, streak };
  });

const uploadInput = z.object({
  items: z.array(z.object({
    name: z.string().max(120).default(""),
    rarity: z.enum(["common", "rare", "ultra", "impossible"]),
    base64: z.string().min(20),
    ext: z.string().max(6).default("jpg"),
  })).min(1).max(24),
});

export const uploadCards = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => uploadInput.parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: roles } = await supabase.from("user_roles").select("role").eq("user_id", userId).eq("role", "admin");
    if (!roles || roles.length === 0) throw new Error("Admin only");
    const results: any[] = [];
    for (const item of data.items) {
      const clean = item.base64.replace(/^data:[^;]+;base64,/, "");
      const bytes = Uint8Array.from(atob(clean), (ch) => ch.charCodeAt(0));
      const path = `library/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${item.ext}`;
      const contentType = item.ext === "png" ? "image/png" : item.ext === "webp" ? "image/webp" : "image/jpeg";
      const { error: upErr } = await supabase.storage.from("photocards").upload(path, bytes, { contentType, upsert: false });
      if (upErr) throw upErr;
      const { data: row, error } = await supabase.from("cards").insert({
        name: item.name || "Photocard",
        rarity: item.rarity,
        image_path: path,
        created_by: userId,
      }).select().single();
      if (error) throw error;
      results.push(row);
    }
    return { inserted: results.length };
  });

export const deleteCard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({ id: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: roles } = await supabase.from("user_roles").select("role").eq("user_id", userId).eq("role", "admin");
    if (!roles || roles.length === 0) throw new Error("Admin only");
    const { data: card } = await supabase.from("cards").select("image_path").eq("id", data.id).maybeSingle();
    if (card?.image_path) await supabase.storage.from("photocards").remove([card.image_path]);
    await supabase.from("cards").delete().eq("id", data.id);
    return { ok: true };
  });

export const toggleCardActive = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({ id: z.string().uuid(), active: z.boolean() }).parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: roles } = await supabase.from("user_roles").select("role").eq("user_id", userId).eq("role", "admin");
    if (!roles || roles.length === 0) throw new Error("Admin only");
    await supabase.from("cards").update({ active: data.active }).eq("id", data.id);
    return { ok: true };
  });

export const updateProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({
    username: z.string().trim().min(1).max(40).optional(),
    fav_group: z.string().max(60).nullable().optional(),
    fav_member: z.string().max(60).nullable().optional(),
    spotify: z.string().max(200).nullable().optional(),
    wall: z.array(z.string().uuid()).max(5).optional(),
  }).parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await supabase.from("profiles").update(data).eq("user_id", userId);
    return { ok: true };
  });

export const moveOwnedCard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({ id: z.string().uuid(), binder_id: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await supabase.from("owned_cards").update({ binder_id: data.binder_id, is_new: false }).eq("id", data.id).eq("user_id", userId);
    return { ok: true };
  });

export const addBinder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({ name: z.string().trim().min(1).max(40), color: z.string().max(20).default("pink") }).parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: row } = await supabase.from("binders").insert({ user_id: userId, name: data.name, color: data.color }).select().single();
    return row;
  });
