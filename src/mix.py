from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

RATE = 48_000
RAW_RATE = 24_000
MAX_FRAMES = RATE * 1800


def edge_fade(audio, frames):
    count = min(frames, len(audio) // 2)
    if count:
        fade = np.linspace(0, 1, count, dtype=np.float32)[:, None]
        audio[:count] *= fade
        audio[-count:] *= fade[::-1]


def effect_audio(clip, executable, ffmpeg):
    seconds = clip["duration"]
    filters = []
    gain = clip["gain"]
    if clip["ambience"] == "distant":
        filters.extend(["lowpass=f=2800", "aecho=0.85:0.88:33|71:0.16|0.09"])
        gain -= 7
    if gain:
        filters.append(f"volume={gain}dB")
    args = ["-ss", str(clip["trim"]), "-i", clip["file"], "-vn", "-t", str(seconds)]
    if filters:
        args.extend(["-af", ",".join(filters)])
    args.extend(["-ar", str(RATE), "-ac", "2", "-f", "f32le", "pipe:1"])
    try:
        raw = ffmpeg(executable, args)
    except RuntimeError as error:
        raise RuntimeError(f"Could not read effect {clip['label']}: {error}") from error
    audio = np.frombuffer(raw, dtype="<f4").reshape(-1, 2).copy()
    if not len(audio) or not np.isfinite(audio).all():
        raise RuntimeError(f"Effect {clip['label']} has no usable audio at the selected trim point.")
    length = round(seconds * RATE)
    if clip["loop"] and len(audio) < length:
        edge_fade(audio, round(0.008 * RATE))
        audio = np.tile(audio, (int(np.ceil(length / len(audio))), 1))[:length].copy()
    else:
        audio = audio[:length]
    edge_fade(audio, round(0.012 * RATE))
    return audio


def assemble(settings, cache, manifest, stretch, ffmpeg):
    executable = settings["ffmpeg"]
    fit_target = settings["target"] if settings["fit"] else None
    capacity = round(fit_target * RATE) if fit_target else MAX_FRAMES
    moves = settings["arrangement"]["speech"]
    effects = []
    for effect in settings["arrangement"]["effects"]:
        start = round(effect["start"] * RATE)
        audio = effect_audio(effect, executable, ffmpeg)
        if start + len(audio) > capacity:
            if fit_target:
                raise RuntimeError(f'{effect["label"]} runs past the {fit_target:.2f}s video slot. Move or shorten it on the timeline.')
            raise RuntimeError("Effects must end within 30 minutes.")
        effects.append((effect, start, audio))
    effects_end = max((start + len(audio) for _, start, audio in effects), default=0)

    speech = []
    for turn in manifest["turns"]:
        chunks = []
        for clip in turn["clips"]:
            if "file" in clip:
                data, sample_rate = sf.read(cache / clip["file"], dtype="float32")
                if sample_rate != RAW_RATE:
                    raise RuntimeError("Unexpected sample rate in the speech cache.")
                chunks.append((data, clip["pace"]))
            else:
                chunks.append((np.zeros(round(clip["seconds"] * RAW_RATE), dtype=np.float32), None))
        speech.append((turn, chunks))

    def layout(extra_speed):
        end = 0
        base = 0
        placed = []
        for turn, chunks in speech:
            parts = [
                data if pace is None else stretch(data, settings["speed"] * pace * extra_speed, executable, np)
                for data, pace in chunks
            ]
            samples = np.concatenate(parts)
            base += round(turn["gap"] * RATE)
            start = max(0, base + round(moves.get(turn["id"], 0) * RATE))
            duration = len(samples) * 2
            placed.append((turn, base, start, samples))
            end = max(end, start + duration)
            base += duration
        return placed, end

    speed = 1
    placed, speech_end = layout(speed)
    unfitted = max(speech_end, effects_end) / RATE
    if fit_target and speech_end > capacity:
        speed = 1.35
        placed, speech_end = layout(speed)
        if speech_end > capacity:
            raise RuntimeError(
                f"The timeline runs to {unfitted:.2f}s and cannot fit {fit_target:.2f}s within the speech speed limit. "
                "Move a speech clip earlier, shorten the passage, or use a longer slot."
            )
        low, high = 1.0, speed
        for _ in range(4):
            trial = (low + high) / 2
            candidate, end = layout(trial)
            if end <= capacity:
                high = speed = trial
                placed, speech_end = candidate, end
            else:
                low = trial
    frames = capacity if fit_target else max(speech_end, effects_end)
    if not frames or frames > MAX_FRAMES:
        raise RuntimeError("The timeline must contain audio and end within 30 minutes.")
    channels = 2 if effects else 1
    audio = np.zeros((frames, channels), dtype=np.float32)
    speech_peak = max((float(np.max(np.abs(samples), initial=0)) for _, _, _, samples in placed), default=0)
    speech_gain = min(0.72 / speech_peak, 2) if speech_peak else 1
    rows = []
    for turn, base, start, samples in placed:
        if len(samples):
            wave = resample_poly(samples, 2, 1).astype(np.float32, copy=False)
            audio[start:start + len(wave)] += wave[:, None] * speech_gain
        rows.append({"id": turn["id"], "speaker": turn["speaker"], "label": turn["label"],
                     "base": base / RATE, "start": start / RATE, "duration": len(samples) * 2 / RATE})
    for _, start, wave in effects:
        audio[start:start + len(wave)] += wave
    peak = float(np.max(np.abs(audio), initial=0))
    if peak > 0.89:
        audio *= 0.89 / peak
    sf.write(Path(settings["output"]), audio, RATE, subtype="PCM_24")
    return {"seconds": frames / RATE, "unfittedSeconds": unfitted, "fitSpeed": speed, "turns": rows,
            "effects": [{"id": item["id"], "duration": len(wave) / RATE} for item, _, wave in effects]}
