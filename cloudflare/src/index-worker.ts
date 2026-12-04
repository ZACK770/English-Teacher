import { WorkerEntrypoint } from "cloudflare:workers";
import type { Env } from "./env";
import { handleSchoolTextGateway } from "./school-text-gateway";
export { default, CallSession, GeminiBudget } from "./index";

/** Private capability exported exclusively to the configured pilot service binding. */
export class SchoolTextGateway extends WorkerEntrypoint<Env> {
  async fetch(request: Request): Promise<Response> {
    return handleSchoolTextGateway(request, this.env);
  }
}
