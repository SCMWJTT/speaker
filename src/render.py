import json
import os
from pathlib import Path
import subprocess
import sys
import traceback

SOURCE_RATE = 24_000
OUTPUT_RATE = 48_000


def event(**payload):
    print("@speaker " + json.dumps(payload), flush=True)


def ffmpeg(executable, args, data=None):
    result = subprocess.run(
        [executable, "-hide_banner", "-loglevel", "error", *args],
        input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if result.returncode:
        raise RuntimeError(result.stderr.decode("utf-8", errors="replace").strip())
    return result.stdout


def stretch(samples, factor, executable, np):
    if abs(factor - 1) < 0.0005:
        return samples
    filters = []
    while factor > 2:
        filters.append("atempo=2")
        factor /= 2
    while factor < 0.5:
        filters.append("atempo=0.5")
        factor *= 2
    filters.append(f"atempo={factor:.8f}")
    result = ffmpeg(executable, [
        "-f", "f32le", "-ar", str(SOURCE_RATE), "-ac", "1", "-i", "pipe:0",
        "-af", ",".join(filters), "-f", "f32le", "pipe:1",
    ], samples.astype("<f4", copy=False).tobytes())
    return np.frombuffer(result, dtype="<f4")


def generate(settings, cache):
    import numpy as np
    import soundfile as sf
    import torch

    sys.path[:0] = [settings["suite"], settings["comfySource"]]
    from engines.chatterbox.tts import ChatterboxTTS

    ffmpeg_path = settings["ffmpeg"]
    references = {}
    for speaker, file in settings["voices"].items():
        reference = cache / f"conditioning-{speaker}.wav"
        ffmpeg(ffmpeg_path, [
            "-y", "-i", file, "-t", "20", "-vn",
            "-ar", str(SOURCE_RATE), "-ac", "1", "-c:a", "pcm_s16le", str(reference),
        ])
        reference_samples, _ = sf.read(reference, dtype="float32")
        if len(reference_samples) < SOURCE_RATE or np.max(np.abs(reference_samples)) < 0.002:
            label = f"Speaker {speaker}" if speaker != "0" else "Narrator"
            raise RuntimeError(f"{label} needs a reference with at least one second of audible speech.")
        references[int(speaker)] = reference

    device = settings["device"]
    if device == "auto":
        device = "cuda" if torch.cuda.is_available() and torch.cuda.mem_get_info()[0] >= 4 * 1024**3 else "cpu"
    if device == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA is unavailable. Choose Auto or CPU.")
    event(phase=f"Loading Chatterbox on {device.upper()}")
    model = ChatterboxTTS.from_local(Path(settings["model"]), device, language="English")
    if model.sr != SOURCE_RATE:
        raise RuntimeError(f"Unexpected Chatterbox sample rate {model.sr}.")

    speech_count = sum(piece["type"] == "speech" for turn in settings["turns"] for piece in turn["plan"])
    spoken = 0
    for turn in settings["turns"]:
        clips = []
        for piece in turn["plan"]:
            if piece["type"] == "pause":
                clips.append({"seconds": piece["seconds"]})
                continue
            spoken += 1
            event(phase=f"Rendering speech {spoken} of {speech_count}", step=spoken, total=speech_count)
            torch.manual_seed(settings["seed"] + spoken - 1)
            reference = references[turn["speaker"]]
            wav = model.generate(
                piece["text"], audio_prompt_path=str(reference),
                exaggeration=piece["expression"], temperature=0.72, cfg_weight=0.50,
            ).squeeze().detach().float().cpu().numpy()
            if not np.isfinite(wav).all() or np.max(np.abs(wav), initial=0) < 0.003:
                raise RuntimeError(f"Chatterbox produced no audible speech for passage {spoken}.")
            audible = np.flatnonzero(np.abs(wav) > 0.003)
            wav = wav[max(0, audible[0] - 1200):min(len(wav), audible[-1] + 1920)].copy()
            fade = min(288, len(wav) // 2)
            if fade:
                wav[:fade] *= np.linspace(0, 1, fade)
                wav[-fade:] *= np.linspace(1, 0, fade)
            file = f"speech-{spoken}.wav"
            sf.write(cache / file, wav, SOURCE_RATE, subtype="FLOAT")
            clips.append({"file": file, "pace": piece["pace"]})
        turn["clips"] = clips

    manifest = {"device": device, "turns": [
        {key: turn[key] for key in ("id", "label", "gap", "speaker", "clips")}
        for turn in settings["turns"]
    ]}
    (cache / "manifest.tmp").write_text(json.dumps(manifest), encoding="utf-8")
    (cache / "manifest.tmp").replace(cache / "manifest.json")
    return manifest


def render(settings):
    import mix

    cache = Path(settings["cache"])
    manifest_path = cache / "manifest.json"
    reused = manifest_path.is_file()
    if reused:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    elif not settings["voices"]:
        manifest = {"device": "cpu", "turns": [
            {**turn, "clips": turn["plan"]} for turn in settings["turns"]
        ]}
    else:
        manifest = generate(settings, cache)
    event(phase="Mixing the timeline" if reused else "Preparing the timeline")
    result = mix.assemble(settings, cache, manifest, stretch, ffmpeg)
    event(result={**result, "device": manifest["device"], "reused": reused})


if __name__ == "__main__":
    try:
        render(json.load(sys.stdin))
    except Exception as error:
        traceback.print_exc()
        event(error=str(error))
        sys.exit(1)
