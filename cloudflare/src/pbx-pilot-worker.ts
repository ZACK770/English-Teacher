import { WorkerEntrypoint } from "cloudflare:workers";
import type { Env } from "./env";
import { CallSession as SharedCallSession } from "./call";
import { piperJoeForPilot } from "./pilot-restaurant-audio";
export { default } from "./pbx-pilot-entry";

export class CallSession extends SharedCallSession {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env.PBX_PILOT_RESTAURANT_REHEARSAL === "1"
      ? { ...env, pilotRestaurantWaiter: piperJoeForPilot }
      : env);
  }
}

export class SchoolVoiceSettings extends WorkerEntrypoint<Env> {
  async fetch(request: Request): Promise<Response> {
    const call = this.env.CALLS.get(this.env.CALLS.idFromName("extension-888"), { locationHint: "weur" });
    const includeTiers = new URL(request.url).searchParams.get("include_tiers") === "1";
    return call.fetch(new Request("https://internal.invalid/v1/internal/school-voice" + (includeTiers ? "?include_tiers=1" : ""), {
      headers: { Authorization: "Bearer " + this.env.PBX_PILOT_ADMIN_TOKEN },
    }));
  }
}

export { YiddishChannel } from "./yiddish-channel";
