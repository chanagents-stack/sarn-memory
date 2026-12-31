type RateLimiter = { limit(options: { key: string }): Promise<{ success: boolean }> };
export type RateContext = { waitUntil(promise: Promise<unknown>): void };
export type RateConfig = {
  RATE_MODE?: string;
  ACTOR_MODE?: string;
  ACTOR_READ?: RateLimiter;
  ACTOR_WRITE?: RateLimiter;
  RATE_OBSERVER?: RateLimiter;
  AUTH_RATE_LIMITER?: RateLimiter;
  BURST_OBSERVER?: RateLimiter;
  BURST_LIMITER?: RateLimiter;
  WRITE_LIMITER?: RateLimiter;
  BURST_MODE?: string;
};
type Scope = "auth" | "api" | "agent";

// Keep keys out of telemetry, including exception messages from the binding.
async function check(limiter: RateLimiter, key: string, scope: Scope, enforce: boolean) {
  try {
    const { success } = await limiter.limit({ key });
    if (enforce) {
      if (success === false) console.log(JSON.stringify({ event: "rate_blocked", scope }));
      return success === false;
    }
    console.log(JSON.stringify({ event: "rate_shadow", scope, would_limit: !success }));
  } catch {
    console.warn(JSON.stringify({ event: "rate_shadow_error", scope }));
    return enforce && scope === "auth";
  }
  return false;
}

// Only trusted, bounded keys. Storage callers must already be authenticated.
type Operation = "key-lookup" | "health" | "login" | "callback" | "mfa" | `${"agent" | "human"}:${"read" | "write"}`;
export async function overloaded(env: RateConfig, key: Operation): Promise<boolean> {
  if (env.BURST_MODE !== "enforce") return false;
  const limiter = key.endsWith(":write") || key === "mfa" ? env.WRITE_LIMITER : env.BURST_LIMITER;
  try {
    if (!limiter) throw new Error("Missing binding");
    const { success } = await limiter.limit({ key });
    if (!success || key === "health") {
      console.log(JSON.stringify({ event: "burst_guard", key, blocked: !success }));
    }
    return success === false;
  } catch {
    console.warn(JSON.stringify({ event: "burst_guard_error", key }));
    return ["login","callback","mfa","key-lookup"].includes(key);
  }
}

// Broad scopes are telemetry only.
async function observeBurst(limiter: RateLimiter, scope: Scope) {
  try {
    const { success } = await limiter.limit({ key: scope });
    console.log(JSON.stringify({ event: "traffic_baseline", scope, aggregate_over_limit: !success }));
  } catch {
    console.warn(JSON.stringify({ event: "rate_aggregate_error", scope }));
  }
}

export async function shouldLimit(ctx: RateContext, env: RateConfig, request: Request, scope: Scope) {
  if (env.RATE_MODE === "off" || (scope === "agent" && env.RATE_MODE === "enforce")) return false;
  const burst = env.RATE_MODE === "observe" && scope !== "agent" ? env.BURST_OBSERVER : undefined;
  if (burst) {
    try {
      ctx.waitUntil(observeBurst(burst, scope));
    } catch {
      // Keep the independent per-IP check available.
    }
  }
  // Agent traffic is a subset of API traffic. Only observe it after authentication.
  const enforce = scope !== "agent" &&
    (env.RATE_MODE === "enforce" || (scope === "auth" && env.RATE_MODE === "auth"));
  const limiter = scope === "auth" ? env.AUTH_RATE_LIMITER : env.RATE_OBSERVER;
  const ip = request.headers.get("CF-Connecting-IP");
  if (!enforce && !burst) console.log(JSON.stringify({ event: "traffic_baseline", scope }));
  if (!limiter || !ip) {
    console.warn(JSON.stringify({ event: "rate_skipped", scope, reason: !limiter ? "binding" : "ip" }));
    return enforce && scope === "auth";
  }

  const result = check(limiter, scope + ":" + ip, scope, enforce);
  if (enforce) return result;
  try {
    ctx.waitUntil(result);
  } catch {
    // A failed background registration must not break the API.
  }
  return false;
}

// Separate from the shared emergency ceiling. Never use credentials as keys.
export async function actorLimited(env: RateConfig, actorId: string, operation: "read" | "write") {
  if (!["observe","enforce"].includes(env.ACTOR_MODE || "")) return false;
  const limiter = operation === "read" ? env.ACTOR_READ : env.ACTOR_WRITE;
  try {
    if (!limiter) throw Error("missing");
    const {success} = await limiter.limit({key:operation + ":" + actorId});
    if (!success) console.warn(JSON.stringify({event:"actor_limit",operation,actorId,mode:env.ACTOR_MODE}));
    return !success && env.ACTOR_MODE === "enforce";
  } catch {
    console.warn(JSON.stringify({event:"actor_limiter_unavailable",operation}));
    return operation === "write" && env.ACTOR_MODE === "enforce";
  }
}
