import type {CascadeConfig} from "./cascade";

export const trialModel = "openai/gpt-6-luna";
export function trialEnabled(mode:string, language:string | undefined, enabled:boolean,
  exceptions:{offer:boolean; qa:boolean; test:boolean; direct:boolean}) {
  return enabled && mode==="free" && (language ?? "en")==="en" &&
    !exceptions.offer && !exceptions.qa && !exceptions.test && !exceptions.direct;
}
export function modelRoute(config:CascadeConfig, primary:boolean) {
  const trial = primary && config.trialRoute && config.model===trialModel;
  return {
    // Override any inherited temperature. With strict routing Luna rejects it (HTTP 404).
    ...(trial ? {temperature:undefined,reasoning:{enabled:false}} : {}),
    provider:{sort:"latency",allow_fallbacks:true,
      ...(trial ? {require_parameters:true,max_price:{prompt:0.10,completion:0.50}} : {})},
  };
}
