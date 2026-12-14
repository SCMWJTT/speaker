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


def render(settings):
    import numpy as np
    import soundfile as sf
    import torch

    sys.path[:0] = [settings["suite"], settings["comfySource"]]
    from engines.chatterbox.tts import ChatterboxTTS

    ffmpeg_path = settings["ffmpeg"]
    output = Path(settings["output"])
    references = {}
    for speaker, file in settings["voices"].items():
        reference = output.with_name(f"conditioning-{speaker}.wav")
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

    speech_count = sum(piece["type"] == "speech" for piece in settings["plan"])
    rendered = []
    spoken = 0
    for piece in settings["plan"]:
        if piece["type"] == "pause":
            rendered.append((np.zeros(round(piece["seconds"] * SOURCE_RATE), dtype=np.float32), None))
            continue

        spoken += 1
        event(phase=f"Rendering passage {spoken} of {speech_count}", step=spoken, total=speech_count)
        torch.manual_seed(settings["seed"] + spoken - 1)
        reference = references[piece.get("speaker", 0)]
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
        rendered.append((wav, settings["speed"] * piece["pace"]))

    def assemble(extra_speed):
        return np.concatenate([
            samples if pace is None else stretch(samples, pace * extra_speed, ffmpeg_path, np)
            for samples, pace in rendered
        ])

    event(phase="Preparing the WAV")
    audio = assemble(1)
    natural_seconds = len(audio) / SOURCE_RATE
    extra_speed = 1.0
    target = settings.get("target") if settings["fit"] else None
    if target:
        capacity = round(target * SOURCE_RATE)
        pause_samples = sum(len(samples) for samples, pace in rendered if pace is None)
        if pause_samples >= capacity:
            raise RuntimeError("Marked pauses already fill the whole video slot.")
        for _ in range(4):
            if len(audio) <= capacity:
                break
            requested = extra_speed * (len(audio) - pause_samples) / (capacity - pause_samples) * 1.003
            if requested > 1.35:
                if extra_speed >= 1.35:
                    break
                requested = 1.35
            extra_speed = requested
            audio = assemble(extra_speed)
        if len(audio) > capacity:
            raise RuntimeError(
                f"The speech cannot fit {target:.2f}s within the 1.35× fitting limit. "
                f"At your selected speed the take was {natural_seconds:.2f}s. Shorten the script "
                "or pauses, increase the speed, or use a longer slot."
            )
        audio = np.pad(audio, (0, capacity - len(audio)))

    peak = float(np.max(np.abs(audio), initial=0))
    if peak > 0:
        audio = audio * min(0.86 / peak, 2)
    ffmpeg(ffmpeg_path, [
        "-y", "-f", "f32le", "-ar", str(SOURCE_RATE), "-ac", "1", "-i", "pipe:0",
        "-ar", str(OUTPUT_RATE), "-c:a", "pcm_s24le", str(output),
    ], audio.astype("<f4", copy=False).tobytes())
    duration = sf.info(output).frames / OUTPUT_RATE
    event(result={"seconds": duration, "unfittedSeconds": natural_seconds, "fitSpeed": extra_speed, "device": device})


if __name__ == "__main__":
    try:
        render(json.load(sys.stdin))
    except Exception as error:
        traceback.print_exc()
        event(error=str(error))
        sys.exit(1)
