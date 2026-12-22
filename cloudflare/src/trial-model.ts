import type {CascadeConfig} from "./cascade";

export const trialModel = "google/gemini-3-flash-preview";
export function trialEnabled(mode:string, language:string | undefined, enabled:boolean,
  exceptions:{offer:boolean; qa:boolean; test:boolean; direct:boolean}) {
  return enabled && mode==="free" && (language ?? "en")==="en" &&
    !exceptions.offer && !exceptions.qa && !exceptions.test && !exceptions.direct;
}
export function modelRoute(config:CascadeConfig, primary:boolean) {
  const trial = primary && config.trialRoute && config.model===trialModel;
  return {
    // Keep provider defaults on the capped trial route.
    ...(trial ? {temperature:undefined,reasoning:{enabled:false}} : {}),
    provider:{sort:"latency",allow_fallbacks:true,
      ...(trial ? {require_parameters:true,max_price:{prompt:0.50,completion:3.00}} : {})},
  };
}
