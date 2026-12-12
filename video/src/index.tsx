import {
  AbsoluteFill,
  Audio,
  Composition,
  OffthreadVideo,
  Sequence,
  getStaticFiles,
  registerRoot,
  staticFile,
  useCurrentFrame,
  interpolate,
  random,
} from "remotion"
import "@fontsource/ibm-plex-mono/400.css"
import "@fontsource/ibm-plex-mono/700.css"
import results from "../../evals/results.json"
import type { EvalResults } from "../../evals/results.schema"
import clips from "../clips.json"
import captions from "../captions.json"
import "./style.css"

const fps = 30
const data = results as EvalResults
const [memory, sweep, learn, attack, plugin] = clips
const scenes = [
  { slot: "title", seconds: 7 },
  { slot: "problem", seconds: 9 },
  memory,
  sweep,
  { slot: "shape", seconds: 5 },
  { slot: "results", seconds: 14 },
  learn,
  attack,
  plugin,
  { slot: "close", seconds: 7 },
]
const frames = (index: number) => fps * scenes.slice(0, index).reduce((sum, s) => sum + s.seconds, 0)

function Guard() {
  return (
    <svg width="210" height="250" viewBox="0 0 160 200" aria-hidden>
      <path fill="#eee4d0" d="M20 83h120v72l15 20H5l15-20z" />
      <rect x="33" y="75" width="94" height="95" fill="#ffcc90" />
      <path fill="#ff3b30" d="M14 10h132l-8 78H22zM32 169h96l25 31H7z" />
      <path fill="#ffb020" d="M15 20h130v8H15zM80 32l15 17-15 17-15-17zM22 68h116v8H22z" />
      <path
        fill="#171416"
        d="M22 76h116v13H22zM47 97h13v16H47zm53 0h13v16h-13zM80 127Q58 111 48 126T22 121Q30 158 80 136Q130 158 138 121Q122 141 112 126T80 127"
      />
      <path fill="#ff623a" d="M80 99l10 25H70z" />
      <path
        fill="#fff5df"
        stroke="#171416"
        strokeWidth="3"
        d="M56 145h48v15H56zM68 145v15m12-15v15m12-15v15"
      />
      <path fill="#ffb020" d="M38 169h84v9H38zM76 185h8v8h-8z" />
    </svg>
  )
}

function Results() {
  const { coverage: c, learning: l } = data
  const fp = c.falsePositives
  return (
    <div className="results">
      <small>Measured recall / {c.set}</small>
      <h2>How many secrets did we find?</h2>
      {(
        [
          ["Rules alone", c.rulesOnly],
          ["Rules + sweeper", c.rulesPlusSweeper],
        ] as const
      ).map(([label, d]) => (
        <div className="row" key={label}>
          <span>{label}</span>
          <div className="track">
            <div style={{ width: d.recall * 100 + "%" }} />
          </div>
          <b>
            {d.found} / {c.n_secrets}
          </b>
          <strong>{(d.recall * 100).toFixed(1)}%</strong>
        </div>
      ))}
      <div className="details">
        <div>
          <small>Held-out false positives</small>
          {fp.fp} / {fp.n_clean}
        </div>
        <div>
          <small>Spans left after sweep</small>
          {c.leftAfter}
        </div>
        {l && (
          <div>
            <small>Rules before → after</small>
            {l.rulesOnlyBefore.found}/{l.rulesOnlyBefore.n} → {l.rulesOnlyAfter.found}/
            {l.rulesOnlyAfter.n}
          </div>
        )}
      </div>
      <aside>
        {Object.entries(data.providers)
          .map(([k, v]) => k + " " + v)
          .join("  /  ")}
        <br />
        {data.generatedAt}
      </aside>
    </div>
  )
}

function Scene({ scene, available }: { scene: (typeof scenes)[number]; available: boolean }) {
  const frame = useCurrentFrame()
  if ("file" in scene && available)
    return (
      <OffthreadVideo
        muted
        src={staticFile(scene.file)}
        style={{ width: "100%", height: "100%", objectFit: "contain", background: "#08090c" }}
      />
    )
  const rise = interpolate(frame, [0, 18], [24, 0], { extrapolateRight: "clamp" })
  function content() {
    if ("file" in scene)
      return (
        <>
          <small>Nutcracker / {scene.title}</small>
          <div className="pending">CLIP: {scene.slot} (recording pending)</div>
          <code>public/{scene.file}</code>
        </>
      )
    switch (scene.slot) {
      case "title":
        return (
          <>
            <Guard />
            <h1>Nutcracker</h1>
            <p>Grok finds it. Code seals it. 1Password keeps it.</p>
          </>
        )
      case "problem":
        return (
          <>
            <small>Chat history / tool logs / agent memory</small>
            <h2>
              The task is over.
              <br />
              <em>The password is still there.</em>
            </h2>
          </>
        )
      case "shape":
        return (
          <>
            <small>Sweeper input / shape only</small>
            <h2>
              Grok sees <em>«a9·12»</em>, never the value
            </h2>
          </>
        )
      case "results":
        return <Results />
      case "close":
        return (
          <>
            <Guard />
            <h2>
              1Password <em>+</em> Grok Bot
            </h2>
            <p>github.com/EdanBarrios/nutcracker</p>
          </>
        )
    }
  }
  return (
    <AbsoluteFill className="center" style={{ transform: "translateY(" + rise + "px)" }}>
      {content()}
    </AbsoluteFill>
  )
}

function Film() {
  const frame = useCurrentFrame()
  const files = new Set(getStaticFiles().map((f) => f.name))
  const ms = (frame * 1000) / fps
  const cue = (captions as { startMs: number; endMs: number; text: string }[]).find(
    (c) => ms >= c.startMs && ms < c.endMs,
  )
  return (
    <AbsoluteFill className="film">
      {Array.from({ length: 80 }, (_, i) => (
        <div
          key={i}
          className="snow"
          style={{
            left: random("x" + i) * 1920,
            top: ((random(i) * 1120 + frame * (0.2 + random("v" + i) * 0.45)) % 1120) - 20,
            opacity: random("a" + i) * 0.32,
            transform: "rotate(45deg) scale(" + (random("s" + i) + 0.25) + ")",
          }}
        />
      ))}
      <header>
        ✳ &nbsp; SANTA’S AGENTHON <span>NUTCRACKER</span>
      </header>
      {scenes.map((scene, i) => (
        <Sequence
          key={scene.slot}
          name={scene.slot}
          from={frames(i)}
          durationInFrames={scene.seconds * fps}
        >
          <Scene scene={scene} available={"file" in scene && files.has(scene.file)} />
        </Sequence>
      ))}
      {files.has("voiceover.wav") && <Audio src={staticFile("voiceover.wav")} />}
      {cue && (
        <footer>
          <span>{cue.text}</span>
        </footer>
      )}
    </AbsoluteFill>
  )
}
registerRoot(() => (
  <Composition
    id="Nutcracker"
    component={Film}
    width={1920}
    height={1080}
    fps={fps}
    durationInFrames={frames(scenes.length)}
  />
))
