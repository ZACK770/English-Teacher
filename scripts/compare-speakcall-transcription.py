"""Compare providers on public SpeakCall prompts and synthetic English audio."""

import argparse
import json
import os
import re
import subprocess
import wave
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass
from io import BytesIO
from math import ceil
from pathlib import Path
from statistics import median
from time import perf_counter
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

ROOT = Path(__file__).resolve().parents[1]
PROVIDERS = ("microsoft", "whisper")
DIGITS = {"אפס": "0", "אחת": "1", "שתיים": "2", "שלוש": "3", "תשע": "9"}
ENGLISH = (
    "Could you repeat that please?",
    "I would like a glass of water.",
    "Can I make an appointment for tomorrow?",
    "I cannot hear you. Please call me back.",
    "I do not know the answer.",
)


@dataclass(frozen=True)
class Clip:
    name: str
    language: str
    reference: str
    audio: bytes
    encoding: str = "wav"


@dataclass(frozen=True)
class Result:
    clip: str
    language: str
    encoding: str
    provider: str
    elapsed_ms: int
    reference_words: int
    errors: int | None
    text_or_error: str


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def ffmpeg(*arguments: str, audio: bytes | None = None) -> bytes:
    return subprocess.check_output(["ffmpeg", "-v", "error", *arguments], input=audio)


def fixtures(equivalence: bool) -> list[Clip]:
    file = ROOT / "docs/phone-menu-audio-review-20261203.json"
    manifest = json.loads(file.read_text(encoding="utf-8"))
    hebrew = []
    for name in ("back", "level-saved", "voicemail", "topic-saved", "more-teachers", "all-levels"):
        entry = manifest[f"ivr-approved-{name}"]
        path = ROOT / "public/brand/phone" / entry["file"]
        with wave.open(str(path), "rb") as stream:
            audio_format = stream.getframerate(), stream.getnchannels(), stream.getsampwidth()
            if audio_format != (8000, 1, 2):
                raise ValueError(f"Unexpected telephone audio format for {name}: {audio_format}")
            pcm = stream.readframes(stream.getnframes())
            hebrew.append(Clip(f"he-{name}", "he", entry["text"], pcm))

    english = []
    for index, phrase in enumerate(ENGLISH):
        voice = "kal" if index % 2 else "slt"
        pcm = ffmpeg(
            "-f",
            "lavfi",
            "-i",
            f"flite=text={phrase}:voice={voice}",
            "-ar",
            "8000",
            "-ac",
            "1",
            "-f",
            "s16le",
            "-",
        )
        english.append(Clip(f"en-{index}", "en", phrase, pcm))

    mixed = []
    for index, en in enumerate(english):
        he = hebrew[index]
        first, second = (en, he) if index % 2 else (he, en)
        mixed.append(
            Clip(
                f"mixed-{index}",
                "mixed",
                f"{first.reference} {second.reference}",
                first.audio + bytes(3200) + second.audio,
            )
        )

    samples = []
    for clip in [*hebrew, *english, *mixed, Clip("silence", "silence", "", bytes(16000))]:
        if (
            equivalence
            and clip.language in ("he", "en")
            and clip.name
            not in {
                "he-voicemail",
                "he-all-levels",
                "en-1",
                "en-3",
            }
        ):
            continue

        pcm = clip.audio
        if equivalence:
            pcm = ffmpeg(
                "-f",
                "s16le",
                "-ar",
                "8000",
                "-ac",
                "1",
                "-i",
                "-",
                "-ar",
                "16000",
                "-f",
                "s16le",
                "-",
                audio=pcm,
            )
        out = BytesIO()
        with wave.open(out, "wb") as stream:
            stream.setparams((1, 2, 16000 if equivalence else 8000, 0, "NONE", "not compressed"))
            stream.writeframes(pcm)
        wav = out.getvalue()
        samples.append(Clip(clip.name, clip.language, clip.reference, wav))

        if equivalence and clip.name in {"he-voicemail", "mixed-1", "mixed-2", "en-1"}:
            noise = "anoisesrc=color=pink:amplitude=0.03:sample_rate=16000:seed=238"
            noisy = ffmpeg(
                "-f",
                "wav",
                "-i",
                "-",
                "-f",
                "lavfi",
                "-i",
                noise,
                "-filter_complex",
                "[0:a][1:a]amix=inputs=2:duration=first:normalize=0",
                "-ar",
                "16000",
                "-ac",
                "1",
                "-f",
                "wav",
                "-",
                audio=wav,
            )
            samples.append(Clip(clip.name + "-noise", clip.language, clip.reference, noisy))

        if clip.name in {"he-voicemail", "mixed-2", "silence"}:
            mp3 = ffmpeg("-f", "wav", "-i", "-", "-f", "mp3", "-", audio=wav)
            samples.append(Clip(clip.name + "-mp3", clip.language, clip.reference, mp3, "mp3"))
    return samples


def words(text: str) -> list[str]:
    simplified = text.lower().replace("\u05f4", "").replace("'", "").replace("’", "")
    return [DIGITS.get(word, word) for word in re.findall(r"[^\W_]+", simplified)]


def distance(reference: list[str], hypothesis: list[str]) -> int:
    prior = list(range(len(hypothesis) + 1))
    for i, expected in enumerate(reference, 1):
        row = [i]
        for j, actual in enumerate(hypothesis, 1):
            row.append(min(row[-1] + 1, prior[j] + 1, prior[j - 1] + (expected != actual)))
        prior = row
    return prior[-1]


def recognize(provider: str, clip: Clip) -> Result:
    audio = b64encode(clip.audio).decode()
    if provider == "microsoft":
        uri = "https://openrouter.ai/api/v1/audio/transcriptions"
        key = os.environ["OPENROUTER_API_KEY"]
        payload = {
            "model": "microsoft/mai-transcribe-2.5",
            "input_audio": {"format": clip.encoding, "data": audio},
        }
        if clip.language in {"he", "en"}:
            payload["language"] = clip.language
    else:
        account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
        uri = f"https://api.cloudflare.com/client/v4/accounts/{account}/ai/run/@cf/openai/whisper-large-v3-turbo"
        key = os.environ["CLOUDFLARE_API_TOKEN"]
        payload = {
            "audio": audio,
            "task": "transcribe",
            "vad_filter": True,
            "condition_on_previous_text": False,
        }
        if clip.encoding == "mp3":
            payload["language"] = "he"

    request = Request(
        uri,
        data=json.dumps(payload).encode(),
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
        },
    )
    reference = words(clip.reference)
    start = perf_counter()
    errors = None
    try:
        with build_opener(NoRedirect).open(request, timeout=20) as response:
            result = json.load(response)
        text = result.get("result", result).get("text")
        if not isinstance(text, str):
            raise ValueError("missing text")
        errors = distance(reference, words(text))
    except HTTPError as error:
        text = f"HTTP {error.code}"
    except Exception as error:
        text = type(error).__name__
    elapsed = round((perf_counter() - start) * 1000)
    return Result(
        clip.name, clip.language, clip.encoding, provider, elapsed, len(reference), errors, text
    )


def summary(rows: list[Result], provider: str, language: str) -> dict:
    matches = [
        row
        for row in rows
        if row.encoding == "wav"
        and row.provider == provider
        and (language == "all" or row.language == language)
    ]
    success = [row for row in matches if row.errors is not None]
    times = sorted(row.elapsed_ms for row in success)
    return {
        "provider": provider,
        "language": language,
        "success": len(success),
        "inputs": len(matches),
        "word_errors": sum(row.errors for row in success if row.errors and row.reference_words),
        "reference_words": sum(row.reference_words for row in success),
        "p50_ms": median(times) if times else None,
        "p90_ms": times[ceil(len(times) * 0.9) - 1] if times else None,
        "silence_false_positives": sum(
            bool(row.text_or_error.strip()) for row in success if row.language == "silence"
        ),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--equivalence", action="store_true", help="check 16 kHz and added noise")
    args = parser.parse_args()
    for name in ("OPENROUTER_API_KEY", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"):
        if not os.environ.get(name):
            parser.error(f"Set {name} before running the benchmark")
    clips = fixtures(args.equivalence)
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = [pool.submit(recognize, provider, clip) for clip in clips for provider in PROVIDERS]
        rows = [job.result() for job in jobs]
    for row in rows:
        print(json.dumps(asdict(row), ensure_ascii=False))
    for provider in PROVIDERS:
        for language in ("he", "en", "mixed", "silence", "all"):
            print(json.dumps(summary(rows, provider, language), ensure_ascii=False))


if __name__ == "__main__":
    main()
