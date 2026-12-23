"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";

type Session =
  | { kind: "loading" | "signed-out" | "demo" | "error" }
  | { kind: "two-factor"; email: string; name?: string }
  | { kind: "signed-in"; actor: { id: string; name?: string; role: string }; expiresAt: number };

const Context = createContext<Session>({ kind: "loading" });
export const useSession = () => useContext(Context);

export function sessionChanged() {
  window.dispatchEvent(new Event("sarn-session"));
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel("sarn-session");
    channel.postMessage("refresh");
    channel.close();
  }
}

export default function SessionProvider({ children }: { children: ReactNode }) {
  const path = usePathname();
  const demo = /^\/wiki(?:\/|$)/.test(path);
  const [state, set] = useState<Session>({ kind: "loading" });
  useEffect(() => {
    if (demo) return;
    let pending: AbortController | undefined;
    let timer: number | undefined;
    function clear() {
      pending?.abort();
      clearTimeout(timer);
      set({ kind: "loading" });
    }
    async function refresh() {
      pending?.abort();
      pending = new AbortController();
      const { signal } = pending;
      try {
        const res = await fetch("/api/auth/me", { cache: "no-store", signal });
        if (signal.aborted) return;
        if (res.status === 401) return set({ kind: "signed-out" });
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (signal.aborted) return;
        if (!data.authenticated || data.actor?.role !== "human" || !Number.isFinite(data.expiresAt))
          return set({ kind: "signed-out" });
        clearTimeout(timer);
        timer = window.setTimeout(() => set({ kind: "signed-out" }), Math.max(0, data.expiresAt - Date.now()));
        if (data.mfa_required) set({ kind: "two-factor", email: data.actor.id, name: data.actor.name });
        else if (data.mfa_verified) set({ kind: "signed-in", actor: data.actor, expiresAt: data.expiresAt });
        else set({ kind: "signed-out" });
      } catch { if (!signal.aborted) set({ kind: "error" }); }
    }
    function restore(e: PageTransitionEvent) { if (e.persisted) void refresh(); }
    function visible() { if (!document.hidden) void refresh(); }
    function reset() { clear(); void refresh(); }
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("sarn-session") : null;
    if (channel) channel.onmessage = reset;
    window.addEventListener("sarn-session", reset);
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", restore);
    document.addEventListener("visibilitychange", visible);
    void refresh();
    return () => {
      channel?.close();
      pending?.abort();
      clearTimeout(timer);
      window.removeEventListener("sarn-session", reset);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", restore);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [demo]);
  return <Context.Provider value={demo ? { kind: "demo" } : state}>{children}</Context.Provider>;
}

export function AccountLink({ children }: { children: ReactNode }) {
  const view = useSession();
  return view.kind === "signed-in" ? <a href="/graph/">เปิดกราฟความรู้</a> : <>{children}</>;
}
