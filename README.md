# Speaker

Speaker is a Windows desktop app for recording narration with a local reference voice. It uses the Chatterbox English model from ComfyUI's TTS Audio Suite. ComfyUI can stay closed during rendering.

## Open the app

Install Node.js 22.12 or later and FFmpeg, then double-click **Start Speaker.cmd**. The launcher installs the pinned Electron dependency on its first run. From a terminal, use **npm ci** once and **npm start** to open the app.

On this machine Speaker looks for the Comfy environment in **G:\_Dev\Comfy** and voice samples in **H:\DATA\comfyui-models\voices**. It checks the shared models folder and Comfy's own model folder for the installed Chatterbox English checkpoint. Use **Engine settings** if you move Comfy, its model, or FFmpeg. The Comfy folder should contain **.venv** and **custom_nodes\tts_audio_suite**.

## Activity bar

Use the left-side icons to open **Voice references**, **Timing**, **System audio**, or **Engine settings**. Click the selected icon again or press **Ctrl+B** to collapse the panel. The duration estimate remains available in the status bar. The **File**, **View**, and **Render** menus expose the same commands from the title bar.

## Reference files and dialogue

**Voice References** lists the audio files in the reference folder. Use the star to move a file to **Preferred**, then choose it in **Voices**. **Effects** lists recorded and imported effects. Both libraries offer playback, rename, and a button to open the folder in Explorer.

**System Audio** records the Windows output mix. Choose **Capture voice reference** or **Capture sound effect**, record a clip, then adjust the selection by dragging the waveform edges or entering Start and End. **Trim from start by default** remembers how many seconds to exclude from each new recording. **Reset trim** restores the full take. Use **Original** and **With cleanup** to compare the same selection. **Level** sets the gain in dB, and optional noise reduction reduces steady background noise. Enter a file name and **Save WAV**. Capture uses uncompressed 48 kHz PCM WAV. Voice references are saved in mono, and effects retain stereo when the recording provides it.

The defaults on this computer are **H:\DATA\AUDIO\comfy\Reference Voices** and **H:\DATA\AUDIO\comfy\Effects**. Change either folder under **Engine Settings → Audio libraries**. Folder changes point Speaker at a new location. Use Explorer to move the files. Effects can be recorded, auditioned, and placed on either effects lane.

Chatterbox uses the audio as the reference, so it needs no transcript. A clean clip of one speaker is best. The installed English model can carry across aspects of the accent, but pronunciation and delivery can vary. The model uses the first few seconds of the clip for voice conditioning.

Use **Dialogue** for up to three voices. Select one reference for each speaker you use, and begin each turn with **Speaker 1:**, **Speaker 2:**, or **Speaker 3:**. The two toolbar buttons label the current line. Cues and timing controls work in both tabs. Speaker labels are parsed as directions and are never included in the generated speech. Separate drafts are kept for Narration and Dialogue.

## Arrange a timeline

- In Narration, separate blocks with blank lines. In Dialogue, each speaker turn is a clip. The first layout follows the order in the passage. Drag a clip or set its **Start** in the inspector to make voices overlap. **Reset start** returns a turn to its default position.
- Drag an effect from the **Effects** library to a lane or use the **+** button. Select a clip to set its lane, start, length, source trim, level, distance, and looping. A clip's trim point is within the source file, and its start is on the timeline.
- The ruler starts with estimates and uses measured speech after the first render. Update the mix after moving clips. Speaker reuses generated speech while the passage, voices, seed, and engine stay the same. Effects stay at their timeline start when fitting a video slot. Move or shorten any effect that runs beyond the slot.
- Use **File → Save timeline project** to keep the passage and placements together. Project files reference the Effects folder by relative file name. Voice assignments are selected in **Voices**.

## Narrate a video block

1. Star a file in **Voice References**, then choose it in **Voices**. Preview it to check that it contains clean speech from one speaker.
2. Type a passage or open a TXT file. Select words and apply **Emphasis** or a **Tone**. Insert a timed pause at the cursor. **Save text** preserves those cues in the TXT file.
3. Adjust speech speed and enter the video slot in seconds. The estimate uses an adjustable words-per-minute baseline plus marked pauses. Tune the baseline using a few rendered blocks from the selected voice.
4. Render the passage and listen to the take. The actual duration appears above the player. Choose **Export WAV** to save 48 kHz, 24-bit PCM. Mixes with effects are stereo. On this machine the first export defaults to **H:\DATA\AUDIO\comfy\Editorial TTS**.

Tone presets change Chatterbox's expression strength and speech pace. Emphasis slows the selected stretch and increases expression strength. Use phrase-length cues for smoother transitions. Results vary with the reference recording, which supplies the voice and much of the delivery.

**Fit WAV to slot** matches the requested duration by preserving marked pauses, padding at the end when a take is short, and accelerating speech up to 1.35× beyond the selected speed when needed. Speaker reports when a passage cannot fit within that limit. The pre-render estimate is for the passage at the selected speed before fitting.

The app saves each tab’s draft and assigned reference paths on this computer. Rendering stays local. Voice samples, model files, and audio exports belong outside this repository.

## Source

The Electron desktop app is in **src/**. **passage.cjs** parses delivery cues and estimates timing. **render.py** runs the installed model and prepares the video-ready WAV. Run **npm test** for the passage and timing checks. Run **npm run dist** to build the Windows x64 installer in **dist/**.

Supported cues include **[tone=warm]…[/tone]**, **[emphasis]…[/emphasis]**, and **[pause=0.5]**. Tone options are neutral, warm, excited, tense, somber, and gentle.
