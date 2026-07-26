import { createFileRoute, Outlet, redirect, Link, useLocation, useNavigate } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { Home, BookOpen, User, Settings as SettingsIcon, Shield } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { me } from "@/lib/aos.functions";
import { toast } from "sonner";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) throw redirect({ to: "/auth" });
    return { user: data.user };
  },
  component: AuthedLayout,
});

function AuthedLayout() {
  const meFn = useServerFn(me);
  const { data } = useQuery({ queryKey: ["me"], queryFn: () => meFn() });
  const location = useLocation();
  const navigate = useNavigate();

  async function signOut() {
    await supabase.auth.signOut();
    toast.success("Signed out");
    navigate({ to: "/auth" });
  }

  const tabs = [
    { to: "/home", label: "Home", icon: Home },
    { to: "/binder", label: "Binder", icon: BookOpen },
    { to: "/profile", label: "Profile", icon: User },
    { to: "/settings", label: "Settings", icon: SettingsIcon },
    ...(data?.isAdmin ? [{ to: "/admin", label: "Admin", icon: Shield }] : []),
  ] as const;

  return (
    <div className="mx-auto flex min-h-screen max-w-2xl flex-col pb-24">
      <header className="flex items-center justify-between px-4 py-3">
        <div className="text-sm">
          <div className="font-semibold">@{data?.profile?.username ?? "…"}</div>
          <div className="text-xs text-muted-foreground">🐣 {data?.profile?.chickens ?? 0}</div>
        </div>
        <button onClick={signOut} className="text-xs text-muted-foreground hover:text-foreground">Sign out</button>
      </header>
      <main className="flex-1 px-4">
        <Outlet />
      </main>
      <nav className="fixed inset-x-0 bottom-0 z-40 border-t bg-card/95 backdrop-blur">
        <div className="mx-auto flex max-w-2xl items-center justify-around px-2 py-2">
          {tabs.map((t) => {
            const active = location.pathname.startsWith(t.to);
            const Icon = t.icon;
            return (
              <Link key={t.to} to={t.to}
                className={`flex flex-col items-center gap-0.5 rounded-xl px-3 py-1.5 text-xs ${active ? "text-primary font-semibold" : "text-muted-foreground"}`}>
                <Icon className="h-5 w-5" />
                {t.label}
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
