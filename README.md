# Speaker

Speaker is a Windows desktop app for recording narration with a local reference voice. It uses the Chatterbox English model from ComfyUI's TTS Audio Suite. ComfyUI can stay closed during rendering.

## Open the app

Install Node.js 22.12 or later and FFmpeg, then double-click **Start Speaker.cmd**. The launcher installs the pinned Electron dependency on its first run. From a terminal, use **npm ci** once and **npm start** to open the app.

On this machine Speaker looks for the Comfy environment in **G:\_Dev\Comfy** and voice samples in **H:\DATA\comfyui-models\voices**. It checks the shared models folder and Comfy's own model folder for the installed Chatterbox English checkpoint. Use **Engine settings** if you move Comfy, its model, or FFmpeg. The Comfy folder should contain **.venv** and **custom_nodes\tts_audio_suite**.

## Reference files and dialogue

**Capture system audio** records the Windows output mix while recording is active. Play the source audio, press **Start recording**, and stop after your selection. Set **Start** and **End**, preview the selection, then **Save WAV**. Speaker saves audio only. The default folder on this machine is **H:\DATA\AUDIO\comfy\Reference Voices**. Use **Open reference folder** to organize or remove files in Explorer. Clearing a speaker assignment leaves the file in its folder.

Chatterbox uses the audio as the reference, so it needs no transcript. A clean clip of one speaker is best. The installed English model can carry across aspects of the accent, but pronunciation and delivery can vary. The model uses the first few seconds of the clip for voice conditioning.

Use **Dialogue** for two voices. Load one file for each speaker, and begin every turn with **Speaker 1:** or **Speaker 2:**. The two toolbar buttons label the current line. Cues and timing controls work in both tabs. Speaker labels are parsed as directions and are never included in the generated speech. Separate drafts are kept for Narration and Dialogue.

## Narrate a video block

1. Load an audio file for the narrator. Preview it to check that it contains clean speech from one speaker.
2. Type a passage or open a TXT file. Select words and apply **Emphasis** or a **Tone**. Insert a timed pause at the cursor. **Save text** preserves those cues in the TXT file.
3. Adjust speech speed and enter the video slot in seconds. The estimate uses an adjustable words-per-minute baseline plus marked pauses. Tune the baseline using a few rendered blocks from the selected voice.
4. Render the passage and listen to the take. The actual duration appears above the player. Choose **Export WAV** to save 48 kHz, 24-bit mono PCM. On this machine the first export defaults to **H:\DATA\AUDIO\comfy\Editorial TTS**.

Tone presets change Chatterbox's expression strength and speech pace. Emphasis slows the selected stretch and increases expression strength. Use phrase-length cues for smoother transitions. Results vary with the reference recording, which supplies the voice and much of the delivery.

**Fit WAV to slot** matches the requested duration by preserving marked pauses, padding at the end when a take is short, and accelerating speech up to 1.35× beyond the selected speed when needed. Speaker reports when a passage cannot fit within that limit. The pre-render estimate is for the passage at the selected speed before fitting.

The app saves each tab’s draft and assigned reference paths on this computer. Rendering stays local. Voice samples, model files, and audio exports belong outside this repository.

## Source

The Electron desktop app is in **src/**. **passage.cjs** parses delivery cues and estimates timing. **render.py** runs the installed model and prepares the video-ready WAV. Run **npm test** for the passage and timing checks. Run **npm run dist** to build the Windows x64 installer in **dist/**.

Supported cues include **[tone=warm]…[/tone]**, **[emphasis]…[/emphasis]**, and **[pause=0.5]**. Tone options are neutral, warm, excited, tense, somber, and gentle.
