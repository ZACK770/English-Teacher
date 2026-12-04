import { BusinessStore, PackageSchema } from "../src/business";
import { buyerQuoteSpeech } from "../src/buyer-quote-speech";
import { buyerQuoteText,SCHOOL_SALES_PACKAGE_IDS } from "../src/payments";
import { BUYER_REQUOTE_COPY } from "../src/buyer-sales";
import { sha256Hex,type Env } from "../src/env";
import { wav } from "../src/audio";

/** Synthetic nonzero PCM, deliberately not an actual production recording.
 * This models an independent review of a given source+rendering+byte hash. */
export async function seedApprovedBuyerAudio(env:Env, includeWarning=true) {
  env.SALES_GOOGLE_AUDIO_MODE="on";
  const b=new BusinessStore(env.DB), clips=new Map<string,string>();
  async function seed(text:string) {
    const spoken=buyerQuoteSpeech(text);
    if(!spoken)throw new Error("Unsupported synthetic quote");
    const hash=await sha256Hex(JSON.stringify(["sales-google-buyer-spoken-v2","Chirp3-HD-Charon","isaacBuyerQuote","0,1",text,spoken]));
    const id="sales-google-"+hash,bytes=wav(new Uint8Array(3200).fill(1),8000),audioHash=await sha256Hex(bytes);
    await b.saveAudio(id,hash,bytes);
    await b.save("buyer-quote-audio-verified",{audio_sha256:audioHash,text_hash:hash},id);
    clips.set("sales-google-"+hash.slice(0,16)+"-"+audioHash.slice(0,16),text);
  }
  for(const id of SCHOOL_SALES_PACKAGE_IDS){
    const pkg=PackageSchema.parse(await b.record("packages",id));
    await seed(buyerQuoteText(pkg,pkg.price_ils));
    if(id==="school-step"&&pkg.first_month_price_ils)await seed(buyerQuoteText(pkg,pkg.first_month_price_ils));
  }
  if(includeWarning)await seed(BUYER_REQUOTE_COPY);
  return clips;
}
