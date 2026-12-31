/**
 * SARN — Role-Based Access Control (RBAC v1.5) & Capability Enforcement
 *
 * Implements L1–L4 Agent Key presets + orthogonal add-ons (memory.ingest,
 * index.manage, history.read, activity.read) and human-only L5/L6 control plane.
 * Legacy read/edit/ingest keys remain backward-compatible and NEVER silently
 * gain elevated mutation or history/trash privileges.
 */

import type { Env, KeyScope, RolePreset } from "../types";
import { listEnv } from "../middleware/path-guard";
import { isFeatureEnabled, normalizeFolderPrefix } from "./access";

export type Capability =
  | "document.read"
  | "document.discover"
  | "document.write"
  | "structure.manage"
  | "history.read"
  | "history.restore"
  | "activity.read"
  | "trash.move"
  | "trash.read"
  | "trash.restore"
  | "index.manage"
  | "memory.ingest"
  | "agent.register"
  | "agent.send"
  | "agent.inbox";

export const ADDON_CAPABILITIES: readonly Capability[] = [
  "memory.ingest",
  "index.manage",
  "history.read",
  "activity.read",
  "agent.register",
  "agent.send",
  "agent.inbox",
] as const;

export const PRESET_CAPABILITIES: Record<RolePreset, readonly Capability[]> = {
  L1: ["document.read", "document.discover"],
  L2: ["document.read", "document.discover", "document.write"],
  L3: ["document.read", "document.discover", "document.write", "structure.manage"],
  L4: [
    "document.read",
    "document.discover",
    "document.write",
    "structure.manage",
    "history.read",
    "history.restore",
    "activity.read",
    "trash.move",
    "trash.read",
    "trash.restore",
  ],
};

export interface EffectivePrincipal {
  actor: string;
  role: "agent" | "human";
  scope?: KeyScope;
  preset?: RolePreset;
  capabilities: Set<Capability>;
  allowedPrefixes: string[];
  label: string;
  keyId?: string;
}

export function isValidPreset(value: unknown): value is RolePreset {
  return value === "L1" || value === "L2" || value === "L3" || value === "L4";
}

export function presetToLegacyScope(preset: RolePreset): KeyScope {
  return preset === "L1" ? "read" : "edit";
}

export function resolveCapabilitiesForKey(input: {
  scope: KeyScope;
  preset?: RolePreset | null;
  capabilitiesJson?: string | null;
  catalogEnabled: boolean;
}): Set<Capability> {
  const caps = new Set<Capability>();

  if (input.preset && isValidPreset(input.preset)) {
    for (const c of PRESET_CAPABILITIES[input.preset]) caps.add(c);
  } else {
    // Legacy key mapping: never silently elevate to L3/L4!
    if (input.scope === "ingest") {
      caps.add("memory.ingest");
    } else if (input.scope === "edit") {
      caps.add("document.read");
      caps.add("document.write");
      if (input.catalogEnabled) caps.add("document.discover");
    } else if (input.scope === "read") {
      caps.add("document.read");
      if (input.catalogEnabled) caps.add("document.discover");
    }
  }

  if (input.capabilitiesJson) {
    try {
      const parsed = JSON.parse(input.capabilitiesJson);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === "string" && isKnownCapability(item)) {
            caps.add(item);
          }
        }
      }
    } catch {
      // Malformed capability JSON fails closed (ignores extra caps).
    }
  }

  return caps;
}

const ALL_CAPABILITIES = new Set<string>([
  "document.read",
  "document.discover",
  "document.write",
  "structure.manage",
  "history.read",
  "history.restore",
  "activity.read",
  "trash.move",
  "trash.read",
  "trash.restore",
  "index.manage",
  "memory.ingest",
  "agent.register",
  "agent.send",
  "agent.inbox",
]);

export function isKnownCapability(value: string): value is Capability {
  return ALL_CAPABILITIES.has(value);
}

export function parseAllowedPrefixes(rawJson: string | null | undefined): {
  prefixes: string[];
  malformed: boolean;
} {
  if (rawJson === undefined || rawJson === null || rawJson === "") {
    return { prefixes: [], malformed: false };
  }
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return { prefixes: [], malformed: true };
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== "string") return { prefixes: [], malformed: true };
      const norm = normalizeFolderPrefix(item);
      if (norm === null || norm === "") return { prefixes: [], malformed: true };
      if (!out.includes(norm)) out.push(norm);
    }
    return { prefixes: out, malformed: false };
  } catch {
    // Malformed persisted policy MUST fail closed, never widen to unrestricted.
    return { prefixes: [], malformed: true };
  }
}

export function isPathWithinAllowedPrefixes(relativePath: string, allowedPrefixes: string[]): boolean {
  if (!allowedPrefixes || allowedPrefixes.length === 0) return true;
  return allowedPrefixes.some((p) => relativePath.startsWith(p));
}

export function isPrefixWithinAllowedPrefixes(prefix: string, allowedPrefixes: string[]): boolean {
  if (!allowedPrefixes || allowedPrefixes.length === 0) return true;
  if (!prefix) return false;
  return allowedPrefixes.some((p) => prefix.startsWith(p));
}

export function resolvePrincipal(
  env: Env,
  auth: {
    actor: string;
    role: "agent" | "human";
    scope?: KeyScope;
    preset?: RolePreset;
    capabilities?: string[];
    allowedPrefixes?: string[];
    keyId?: string;
    label?: string;
  },
  oauthGrantCaps?: Set<Capability> | null,
): EffectivePrincipal {
  const catalogEnabled = isFeatureEnabled(env.SEARCH_CATALOG);
  if (auth.role === "human") {
    return {
      actor: auth.actor,
      role: "human",
      capabilities: new Set<Capability>(Array.from(ALL_CAPABILITIES) as Capability[]),
      allowedPrefixes: [],
      label: auth.label || auth.actor,
    };
  }

  let caps = resolveCapabilitiesForKey({
    scope: auth.scope ?? "read",
    preset: auth.preset ?? null,
    capabilitiesJson: auth.capabilities ? JSON.stringify(auth.capabilities) : null,
    catalogEnabled,
  });

  // R02: Intersect key capabilities with OAuth grant capabilities when called via /oauth/mcp.
  // An OAuth token can NEVER exceed the capabilities explicitly consented in its grant.
  if (oauthGrantCaps) {
    const intersected = new Set<Capability>();
    for (const c of caps) {
      if (oauthGrantCaps.has(c)) intersected.add(c);
    }
    caps = intersected;
  }

  return {
    actor: auth.actor,
    role: "agent",
    scope: auth.scope,
    preset: auth.preset,
    capabilities: caps,
    allowedPrefixes: auth.allowedPrefixes ?? [],
    label: auth.label || auth.actor,
    keyId: auth.keyId,
  };
}

export function hasCapability(principal: EffectivePrincipal, cap: Capability): boolean {
  if (principal.role === "human") return true;
  return principal.capabilities.has(cap);
}

/**
 * Human-only L5 Administrator check.
 */
export function isHumanAdmin(env: Env, email: string): boolean {
  const lower = email.toLowerCase();
  return (
    listEnv(env.KEY_ADMIN_EMAILS).some((e) => e.toLowerCase() === lower) ||
    isHumanOwner(env, email)
  );
}

/**
 * Human-only L6 Super Admin / Owner check.
 */
export function isHumanOwner(env: Env, email: string): boolean {
  const lower = email.toLowerCase();
  const owners = listEnv(env.OWNER_EMAILS);
  const effective = owners.length > 0 ? owners : listEnv(env.KEY_ADMIN_EMAILS);
  return effective.some((e) => e.toLowerCase() === lower);
}

/**
 * Maps each MCP tool to its required capabilities and feature flag gate.
 */
export function isToolAllowedForPrincipal(
  env: Env,
  principal: EffectivePrincipal,
  toolName: string,
): boolean {
  const catalog = isFeatureEnabled(env.SEARCH_CATALOG);
  const structure = isFeatureEnabled(env.STRUCTURE_TOOLS);
  const history = isFeatureEnabled(env.HISTORY_TOOLS);
  const trash = isFeatureEnabled(env.TRASH_TOOLS);

  switch (toolName) {
    case "wiki_index":
      return principal.allowedPrefixes.length === 0 && hasCapability(principal, "document.read");
    case "wiki_read":
      return hasCapability(principal, "document.read");
    case "wiki_list":
    case "wiki_search":
    case "wiki_related":
    case "wiki_index_status":
      return catalog && hasCapability(principal, "document.discover");
    case "wiki_write":
      return hasCapability(principal, "document.write");
    case "wiki_reindex":
    case "wiki_index_job":
    case "wiki_index_cancel":
      return catalog && hasCapability(principal, "index.manage");
    case "wiki_mkdir":
    case "wiki_rename":
    case "wiki_move":
    case "wiki_folder_move":
      return structure && hasCapability(principal, "structure.manage") && hasCapability(principal, "document.write");
    case "wiki_history":
    case "wiki_version_read":
    case "wiki_diff":
      return history && hasCapability(principal, "history.read") && hasCapability(principal, "document.read");
    case "wiki_restore":
      return (
        history &&
        hasCapability(principal, "history.restore") &&
        hasCapability(principal, "history.read") &&
        hasCapability(principal, "document.write")
      );
    case "wiki_activity":
      return (history || trash) && hasCapability(principal, "activity.read");
    case "wiki_trash":
      return trash && hasCapability(principal, "trash.move") && hasCapability(principal, "document.write");
    case "wiki_trash_list":
      return trash && hasCapability(principal, "trash.read");
    case "wiki_trash_restore":
      return trash && hasCapability(principal, "trash.restore") && hasCapability(principal, "document.write");
    case "memory_ingest":
      return principal.allowedPrefixes.length === 0 && hasCapability(principal, "memory.ingest");
    case "agent_register":
      return env.A2A_TOOLS === "true" && principal.allowedPrefixes.length === 0 && hasCapability(principal, "agent.register");
    case "agent_send":
      return env.A2A_TOOLS === "true" && principal.allowedPrefixes.length === 0 && hasCapability(principal, "agent.send");
    case "agent_inbox":
      return env.A2A_TOOLS === "true" && principal.allowedPrefixes.length === 0 && hasCapability(principal, "agent.inbox");
    default:
      return false;
  }
}
