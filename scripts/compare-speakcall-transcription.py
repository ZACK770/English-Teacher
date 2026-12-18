from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
from statistics import median
from time import perf_counter
from urllib.error import HTTPError
from math import ceil
from urllib.request import Request, urlopen
import json
import os
import re
import subprocess
import wave
import sys

if sys.argv[1:] not in ([], ["--equivalence"]):
    raise SystemExit("usage: python scripts/compare-speakcall-transcription.py [--equivalence]")
equivalence = "--equivalence" in sys.argv
account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
root = Path(__file__).resolve().parents[1]
assets = root / 'public/brand/phone'
manifest = json.loads((root / 'docs/phone-menu-audio-review-20261203.json').read_text())
clips = []
for name in ['back','level-saved','voicemail','topic-saved','more-teachers','all-levels']:
    entry = manifest['ivr-approved-' + name]
    with wave.open(str(assets / entry['file']), 'rb') as stream:
        assert stream.getframerate() == 8000 and stream.getnchannels() == 1 and stream.getsampwidth() == 2
        clips.append(('he-' + name, 'he', entry['text'], stream.readframes(stream.getnframes())))
english_samples = [
    'Could you repeat that please?',
    'I would like a glass of water.',
    'Can I make an appointment for tomorrow?',
    'I cannot hear you. Please call me back.',
    'I do not know the answer.',
]
for idx, phrase in enumerate(english_samples):
    pcm = subprocess.check_output(['ffmpeg','-v','error','-f','lavfi','-i',f"flite=text={phrase}:voice={'kal' if idx%2 else 'slt'}",'-ar','8000','-ac','1','-f','s16le','-'])
    clips.append((f'en-{idx}', 'en', phrase, pcm))
for idx in range(5):
    he, en = clips[idx], clips[6+idx]
    parts = [he, en] if idx % 2 == 0 else [en, he]
    clips.append((f'mixed-{idx}', 'mixed', ' '.join(part[2] for part in parts), bytes(3200).join(part[3] for part in parts)))
clips.append(('silence','silence','',bytes(16000)))
variants = []
for label, lang, phrase, pcm in clips:
    if equivalence and lang not in ('mixed','silence') and label not in ('he-voicemail','he-all-levels','en-1','en-3'):
        continue
    if equivalence:
        pcm = subprocess.check_output(['ffmpeg','-v','error','-f','s16le','-ar','8000','-ac','1','-i','-','-ar','16000','-f','s16le','-'],input=pcm)
    wav = BytesIO()
    with wave.open(wav, 'wb') as stream:
        stream.setparams((1,2,16000 if equivalence else 8000,0,'NONE','not compressed'))
        stream.writeframes(pcm)
    variants.append((label,lang,phrase,'wav',wav.getvalue()))
    if equivalence and label in ['he-voicemail','mixed-1','mixed-2','en-1']:
        noisy = subprocess.check_output(['ffmpeg','-v','error','-f','wav','-i','-','-f','lavfi','-i',
            'anoisesrc=color=pink:amplitude=0.03:sample_rate=16000:seed=238',
            '-filter_complex','[0:a][1:a]amix=inputs=2:duration=first:normalize=0','-ar','16000','-ac','1','-f','wav','-'],input=wav.getvalue())
        variants.append((label+'-noise',lang,phrase,'wav',noisy))
    if label in ['he-voicemail','mixed-2','silence']:
        mp3 = subprocess.check_output(['ffmpeg','-v','error','-f','wav','-i','-','-f','mp3','-'],input=wav.getvalue())
        variants.append((label+'-mp3',lang,phrase,'mp3',mp3))

digits = {'אפס':'0','אחת':'1','שתיים':'2','שלוש':'3','תשע':'9'}
def words(text):
    return [digits.get(w,w) for w in re.findall(r'[^\W_]+',text.lower().replace('\u05f4','').replace("'",'').replace('’',''),re.UNICODE)]

def distance(a,b):
    buf=list(range(len(b)+1))
    for idx,left in enumerate(a,1):
        row=[idx]
        for j,right in enumerate(b,1):
            row.append(min(row[-1]+1,buf[j]+1,buf[j-1]+(left!=right)))
        buf=row
    return buf[-1]

def send(which,sample):
    label,lang,phrase,fmt,audio=sample
    data=b64encode(audio).decode()
    if which=='microsoft':
        body={'model':'microsoft/mai-transcribe-2.5','input_audio':{'format':fmt,'data':data}}
        if lang in ('he','en'):body['language']=lang
        uri='https://openrouter.ai/api/v1/audio/transcriptions'
        key=os.environ['OPENROUTER_API_KEY']
    else:
        uri=f'https://api.cloudflare.com/client/v4/accounts/{account}/ai/run/@cf/openai/whisper-large-v3-turbo'
        body={'audio':data,'task':'transcribe','vad_filter':True,'condition_on_previous_text':False}
        if fmt=='mp3': body['language']='he'
        key=os.environ['CLOUDFLARE_API_TOKEN']
    start=perf_counter()
    try:
        request=Request(uri,data=json.dumps(body).encode(),headers={'Authorization':'Bearer '+key,'Content-Type':'application/json'})
        with urlopen(request,timeout=20) as response: result=json.load(response)
        output=result.get('result',result).get('text')
        if not isinstance(output,str): raise ValueError('missing text')
        return (label,lang,fmt,which,round((perf_counter()-start)*1000),len(words(phrase)),distance(words(phrase),words(output)),output)
    except HTTPError as err:
        return (label,lang,fmt,which,round((perf_counter()-start)*1000),len(words(phrase)),None,f'HTTP {err.code}')
    except Exception as err:
        return (label,lang,fmt,which,round((perf_counter()-start)*1000),len(words(phrase)),None,type(err).__name__)

with ThreadPoolExecutor(max_workers=4) as pool:
    rows=list(pool.map(lambda x:send(*x),[(p,v) for v in variants for p in ['microsoft','whisper']]))
for row in rows: print(json.dumps(row,ensure_ascii=False))
for provider in ['microsoft','whisper']:
    for lang in ['he','en','mixed','silence','all']:
        same=[r for r in rows if r[2]=='wav' and r[3]==provider and (r[1]==lang or lang=='all')]
        ok=[r for r in same if r[6] is not None]
        if ok:
            denom=sum(r[5] for r in ok)
            errors=sum(r[6] for r in ok if r[5])
            print('summary',provider,lang,len(ok),len(same),errors,denom,round(errors*100/denom,1) if denom else None,median(r[4] for r in ok), sorted(r[4] for r in ok)[ceil(len(ok)*.9)-1],sum(bool(r[7].strip()) for r in ok if not r[5]))
