// Only render brand names at the speech boundary. Keep the transcript intact.
export function planSpeech(text:string):string{
  return text.replace(/[א-ת\u0591-\u05c7]+(?:[ \t־-]+ט[\u0591-\u05c7]*ו[\u0591-\u05c7]*ק(?![א-ת]))?/gu,word=>{
    const plain=word.replace(/[\u0591-\u05c7]/gu,"");
    const match=/^([ובלכה]{0,2})(סמול[ \t־-]*טוק|פרו)$/.exec(plain);
    if(!match)return word;
    return (match[1]?match[1]+" ":"")+(match[2]==="פרו"?"Pro":"Small Talk");
  });
}
export function blueSpeech(text:string):string{
  return planSpeech(text).replace(/<\/?en>/gi,"").replace(/[A-Za-z]+(?:['’][A-Za-z]+)*(?:[ \t]+[A-Za-z]+(?:['’][A-Za-z]+)*)*/g,"<en>$&</en>");
}
