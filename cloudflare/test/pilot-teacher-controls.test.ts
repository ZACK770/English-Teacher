import { describe,expect,it,vi } from "vitest";
import { controlsFromSettings, buildSystemInstruction } from "../src/controls";
import { DEFAULT_TUTOR_PROMPT } from "../src/defaults";
import { loadPilotTeacherControls } from "../src/pilot-teacher-controls";

const approved="You are the approved all-level telephone English teacher. Use concise natural conversation and brief Hebrew help.";
function dbWith(settings:unknown) {
  const first=vi.fn(async()=>settings===undefined?null:{settings_json:typeof settings==="string"?settings:JSON.stringify(settings)});
  const bind=vi.fn(()=>({first}));
  const prepare=vi.fn(()=>({bind}));
  return {db:{prepare} as unknown as D1Database,prepare,bind,first};
}

describe("888 production teaching profile parity",()=>{
  it("replaces the actual legacy Maya base with approved production pedagogy, preserving isolated settings",async()=>{
    const local={...controlsFromSettings(false),voice:"Orus",model:"models/pilot-only",temperature:0.2,
      vad_silence_ms:400,transcription_language_codes:["en-US"],max_call_minutes:8,custom_vocabulary:["legacy"]};
    expect(local.base_prompt).toBe(DEFAULT_TUTOR_PROMPT);
    const production={base_prompt:approved,opening_message:"Approved short phone opening.",custom_instructions:"No invented learning achievements.",
      required_template_instructions:"Keep one scene and one question.",learning_goal:"Spoken English",target_lesson_minutes:12,
      ending_policy:"learner_only",custom_vocabulary:["school target"],
      voice:"Puck",model:"models/production-only",temperature:1.5,vad_silence_ms:1500,transcription_language_codes:["he-IL"],
      store_transcripts:true,max_call_minutes:99,session_end_action:"return_to_menu"};
    const source=dbWith(production);
    const result=await loadPilotTeacherControls(source.db,local);
    expect(result.source).toBe("production_profile");
    expect(result.controls).toMatchObject({
      base_prompt:approved,opening_message:production.opening_message,custom_instructions:production.custom_instructions,
      required_template_instructions:production.required_template_instructions,learning_goal:"Spoken English",target_lesson_minutes:12,
      custom_vocabulary:["school target"],voice:"Orus",model:"models/pilot-only",temperature:0.2,vad_silence_ms:400,
      transcription_language_codes:["en-US"],store_transcripts:false,max_call_minutes:8,session_end_action:"hangup",
    });
    const compiled=buildSystemInstruction(result.controls,"");
    expect(compiled).toContain(approved);
    expect(compiled).not.toContain("eighth-grade");
    expect(compiled).not.toContain("SAY the summary and the points aloud");
    expect(source.prepare).toHaveBeenCalledExactlyOnceWith("SELECT settings_json FROM tutor_profile_settings WHERE profile_id = ?");
    expect(source.bind).toHaveBeenCalledExactlyOnceWith("isaac-basic");
    expect(source.first).toHaveBeenCalledOnce();
  });

  it.each([
    ["missing_binding",undefined],["missing_profile",dbWith(undefined).db],["invalid_profile",dbWith("{bad json").db],
    ["invalid_profile",dbWith({base_prompt:"too short"}).db],
    ["database_unavailable",{prepare:()=>{throw Error("unavailable")}} as unknown as D1Database],
  ] as const)("uses safe all-level fallback when %s",async(reason,db)=>{
    const local={...controlsFromSettings(false),temperature:0.7,custom_instructions:"Lab-local guidance."};
    const result=await loadPilotTeacherControls(db,local);
    expect(result).toMatchObject({source:"pilot_fallback",reason,controls:{temperature:0.7,custom_instructions:"Lab-local guidance.",store_transcripts:false}});
    expect(result.controls.base_prompt).toContain("all levels");
    expect(result.controls.base_prompt).not.toContain("Maya");
    expect(result.controls.base_prompt).not.toContain("points aloud");
  });

  it("preserves intentional non-legacy local teacher prompt when production is unavailable",async()=>{
    const local={...controlsFromSettings(false),base_prompt:approved};
    expect(await loadPilotTeacherControls(undefined,local)).toEqual({controls:local,source:"pilot_fallback",reason:"missing_binding"});
  });
});
