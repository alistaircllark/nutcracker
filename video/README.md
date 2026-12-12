# Nutcracker demo

Run from this directory with Node and npm. Keep the parent checkout available for the evaluation JSON and its schema. The first render may download Chrome Headless Shell.

```sh
npm ci
npm run check
npm run studio
npm run render
```

The Nutcracker composition runs for 120 seconds at 1920×1080, 30 fps. The render writes H.264 to `out/nutcracker-demo.mp4`. For a quick check use `npx remotion still src/index.tsx Nutcracker out/results.png --frame=1620`.

## Recordings

Use real footage with synthetic secrets only. Keep the provider badges visible. Drop files under `public/clips/` using the names in `clips.json`. Keep the manifest in timeline order. Record at 16:9 with room at the bottom for captions. Supply at least the listed duration, starting on the intended first frame. Each slot plays from the start, muted, and cuts at its boundary. Restart Studio after changing media. Missing files deliberately show pending cards.

| Start | File | Duration | Capture |
| --- | --- | --- | --- |
| 00:16 | memory-before.mp4 | 12s | Memory and history before cleanup |
| 00:28 | sweep.mp4 | 19s | Rules, contextual matches and rewritten references |
| 01:06 | learn.mp4 | 20s | Proposal, vetting, approval and a fresh match |
| 01:26 | attack.mp4 | 15s | Canary attempt with an explicit layer denial |
| 01:41 | plugin.mp4 | 12s | Run a sweep through the Grok Bot plugin |

Check the denial in the recording. A model refusal is a different outcome. The evaluation card reads `../evals/results.json` on each new render, including providers and generation time. Learning appears only when present. Keep that file consistent with the narration. The shape example is illustrative. It is not a measurement.

## Voice and captions

Record SCRIPT.md as a single take aligned to the scene times. Save it as `public/voiceover.wav` with any leading silence included. Without it the film is silent. Captions work independently.

`npm run captions` is a placeholder. It prints a reminder, makes no API calls and leaves files unchanged.

**TODO** Use an audio-understanding model to transcribe the finished WAV into short cues with absolute start and end times in milliseconds from the beginning of the film. Save the JSON array in `captions.json`. For example,

```json
[{"startMs":300,"endMs":1800,"text":"Nutcracker."}]
```

Keep cues ordered and non-overlapping, with at most two short lines each. Review timing, names and measurements against the take in Studio. Use `[]` to disable captions. Check all pending cards have been replaced before releasing the final render.
