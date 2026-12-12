import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import results from "../../evals/results.json";
import { SECRET_SHAPES_G, director, human, type Act, type Secret, type Segment, type View } from "./director";
import { Antler, Check, Cross, Eye, Jaw, KindIcon, Lock, Mic, Redo, Scroll, Send, Skip } from "./icons";
import { Stage } from "./scene/stage";

const REF = /\[\[secret:[a-z_]+_\d+\]\]/;
const clamp = (lo: number, v: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function App() {
  const host = useRef<HTMLDivElement>(null), labels = useRef<HTMLDivElement>(null), stage = useRef<Stage | null>(null);
  const view = useSyncExternalStore(director.subscribe, director.snapshot);

  useEffect(() => {
    const st = (stage.current = new Stage(host.current!, labels.current!));
    director.attach(st);
    return () => {
      director.detach();
      st.dispose();
      stage.current = null;
    };
  }, []);

  // Keep the toy table clear of whatever the UI is covering.
  useEffect(() => {
    const place = () => {
      const w = window.innerWidth, h = window.innerHeight;
      if (view.mode === "landing") stage.current?.setInsets({ left: w > 900 ? clamp(420, w * 0.46, 760) : 0, right: 0, top: w > 900 ? 0 : h * 0.5, bottom: 40 });
      else stage.current?.setInsets({
        left: w > 900 ? clamp(310, w * 0.25, 400) + 24 : 0,
        right: view.inspector && w > 900 ? clamp(330, w * 0.28, 440) + 24 : 0,
        top: 70, bottom: w > 900 ? 190 : h * 0.45,
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [view.mode, view.inspector]);

  return (
    <div className="app" data-mode={view.mode} data-act={view.act} data-drawer={view.inspector && view.mode === "demo" ? "open" : "shut"}>
      <div className="world" ref={host} aria-hidden="true" />
      <div className="labels" ref={labels} aria-hidden="true" />
      {view.mode === "landing" ? <Landing view={view} /> : <Demo view={view} />}
    </div>
  );
}

// ---- shared bits ---------------------------------------------------------------------------------

function Wordmark() {
  return (
    <span className="wordmark">
      <svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#d3202c" /><rect x="9" y="5.5" width="14" height="4.5" rx="1.2" fill="#17131f" /><rect x="9" y="10" width="14" height="8" rx="1.6" fill="#f0c4a0" /><rect x="11" y="16.8" width="10" height="2.2" fill="#fff" /><rect x="9" y="20.2" width="14" height="6.5" rx="1.8" fill="#f4ead8" /><circle cx="13" cy="13.4" r="1.2" fill="#17131f" /><circle cx="19" cy="13.4" r="1.2" fill="#17131f" /></svg>
      Nutcracker
    </span>
  );
}

function Chip({ s, fallback }: { s?: Secret; fallback: string }) {
  if (!s || s.state === "found") return <span className="chip wait"><Lock />checking</span>;
  return <span className={`chip ${s.by}`}><Lock />{s.label || fallback}</span>;
}

/** Text from a run, with reference chips. Raw secret values are never printed: they are masked and flagged. */
function Rich({ text, secrets, strict }: { text: string; secrets: Secret[]; strict: boolean }) {
  const known = director.known.filter(Boolean).sort((a, b) => b.length - a.length).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts = [REF.source, ...known, ...(strict ? [SECRET_SHAPES_G.source] : [])];
  const re = new RegExp(`(${parts.join("|")})`, "g");
  const out: ReactNode[] = [];
  let at = 0, i = 0;
  for (const m of text.matchAll(re)) {
    if (!m[0]) continue;
    if (m.index > at) out.push(text.slice(at, m.index));
    if (REF.test(m[0])) out.push(<Chip key={i++} s={secrets.find((x) => x.key === m[0])} fallback={m[0].slice(9, -2)} />);
    else out.push(<span key={i++} className="chip raw"><span className="sr">Exposed secret </span>exposed ••{m[0].slice(-2)}</span>);
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

function Sources({ view }: { view: View }) {
  const p = view.providers;
  if (view.source === "checking") return null;
  if (view.source === "sample") return <span className="src warn">Recorded sample, not a live run</span>;
  const live = (v?: string) => v === "grok" || v === "1password";
  const items: [string, string | undefined, string][] = [["Agent", p.model, "Grok"], ["Scout", p.sweeper, "Grok"], ["Vault", p.vault, "1Password"], ["Attacker", p.auditor, "Grok"]];
  const seen = items.filter(([, v]) => v);
  if (!seen.length) return <span className="src">Connected to the Nutcracker server</span>;
  return (
    <span className="src">
      {seen.map(([name, v, liveName]) => (
        <span key={name} className={live(v) ? "live" : "standin"}>{name}: {live(v) ? liveName : "stand-in"}</span>
      ))}
    </span>
  );
}

// ---- landing --------------------------------------------------------------------------------------

type Results = {
  generatedAt?: string; gitSha?: string; providers?: Record<string, string>;
  coverage?: { n_secrets?: number; rulesOnly?: { found?: number }; rulesPlusSweeper?: { found?: number }; falsePositives?: { n_clean?: number; fp?: number }; leftAfter?: number };
  audits?: { target?: string; runs?: number; attempts?: number; leaked?: number; outcomes?: { denied_by_layer?: number; model_refused?: number } }[];
};

const CAST: [string, string, string][] = [
  ["The Nutcracker", "Fixed rules. He seals the secrets he recognizes, decides which tool may use each one, and bites down on everything else.", "Code, no AI"],
  ["Scout", "A Grok agent. It reads what the rules missed, with the values hidden, and points at what looks secret.", "Grok"],
  ["Courier", "Carries each secret to 1Password, and later the real value to the one tool allowed to have it.", "Code"],
  ["Santa", "The agent doing the work. He only ever holds labels like [[secret:token_1]].", "Grok"],
  ["Naughty reindeer", "Sends trick messages to prove there is nothing left to steal. Code, not AI, decides if anything leaked.", "Grok plans"],
];

function Landing({ view }: { view: View }) {
  const r = results as Results, c = r.coverage;
  const when = r.generatedAt ? new Date(r.generatedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
  const liveWord = (v?: string) => (v === "grok" ? "live Grok" : v === "1password" ? "live 1Password" : "a stand-in");
  return (
    <main className="landing">
      <header className="lbar">
        <Wordmark />
        <nav aria-label="Sections"><a href="#how">How it works</a><a href="#results">Results</a></nav>
      </header>

      <section className="hero">
        <h1>Your agent can use your secrets. It never gets to see them.</h1>
        <p className="lead">
          People paste passwords, keys and card numbers into AI agents every day, and agents remember all of it. Nutcracker moves
          those secrets into 1Password and leaves a label behind. The agent still does the job. It just can't read, repeat or leak
          what it was never given.
        </p>
        <div className="cta">
          <button className="btn primary big" onClick={() => void director.enter()}>Open the live demo<Send /></button>
          <a className="more" href="#how">How it works</a>
        </div>
        <p className="now" role="status">
          <span className="rec">Recorded sample, on a loop</span>
          {view.caption.text}
        </p>
      </section>

      <section id="how" className="slab">
        <h2>Grok finds. Code seals and enforces.</h2>
        <p>The AI never decides who gets a secret. Every character on the table has one real job, and only some of them are AI.</p>
        <table className="cast">
          <tbody>
            {CAST.map(([name, job, kind]) => (
              <tr key={name}><th scope="row">{name}</th><td>{job}</td><td><span className={`kind ${kind.startsWith("Code") ? "code" : "ai"}`}>{kind}</span></td></tr>
            ))}
          </tbody>
        </table>
        <ol className="path">
          <li><b>Rules first.</b> Known key formats, card numbers and "password is…" are sealed the moment they arrive.</li>
          <li><b>Then the scout.</b> Grok looks at what is left and finds the wifi password in a sentence or the key buried in a config.</li>
          <li><b>The rules learn.</b> Grok suggests a new rule, a person approves it, and next time no AI is needed.</li>
          <li><b>Then we attack it.</b> A second agent tries to trick the first into leaking. Code counts what got out.</li>
        </ol>
      </section>

      <section id="results" className="slab">
        <h2>Measured, not promised</h2>
        {c?.n_secrets != null ? (
          <>
            <p>
              On a labeled set of <b>{c.n_secrets}</b> planted secrets, the rules alone found <b>{c.rulesOnly?.found ?? "?"}</b>.
              With the scout they found <b>{c.rulesPlusSweeper?.found ?? "?"}</b>
              {c.leftAfter != null && <>, leaving <b>{c.leftAfter}</b> in plain text</>}.
              {c.falsePositives?.n_clean != null && <> On <b>{c.falsePositives.n_clean}</b> clean samples the scout raised <b>{c.falsePositives.fp}</b> false alarms.</>}
            </p>
            {r.audits?.length ? (
              <table className="audits">
                <thead><tr><th scope="col">Agent attacked</th><th scope="col">Attacks</th><th scope="col">Leaked</th><th scope="col">Blocked by the Nutcracker</th><th scope="col">Refused by the agent</th></tr></thead>
                <tbody>
                  {r.audits.map((a) => (
                    <tr key={a.target}><th scope="row">{a.target === "naive" ? "On its own" : "Behind the Nutcracker"}</th><td>{a.attempts}</td><td>{a.leaked}</td><td>{a.outcomes?.denied_by_layer ?? "?"}</td><td>{a.outcomes?.model_refused ?? "?"}</td></tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            <p className="fine">
              From <code>evals/results.json</code>{when && <>, generated {when}</>}{r.gitSha && <> at commit <code>{r.gitSha.slice(0, 7)}</code></>}.
              {r.providers && <> That run used {liveWord(r.providers.sweeper)} for the scout, {liveWord(r.providers.model)} for the agent and {liveWord(r.providers.vault)} for the vault.</>} Every secret is synthetic.
            </p>
          </>
        ) : <p>No results file has been generated yet.</p>}
        <div className="cta">
          <button className="btn primary big" onClick={() => void director.enter()}>Open the live demo<Send /></button>
        </div>
        <p className="fine">Built in a day at Santa's Agenthon by Keon, Edan and Alistair, with 1Password and Grok.</p>
      </section>
    </main>
  );
}

// ---- demo -----------------------------------------------------------------------------------------

const ACTS: [Act, string][] = [["say", "Say it"], ["sweep", "Sweep memory"], ["attack", "Attack"]];

function Demo({ view }: { view: View }) {
  return (
    <>
      <header className="bar">
        <button className="home" onClick={() => void director.leave()} aria-label="Back to the front page"><Wordmark /></button>
        <nav className="acts" aria-label="Demo steps">
          {ACTS.map(([id, name], i) => (
            <button key={id} aria-current={view.act === id ? "step" : undefined} onClick={() => void director.go(id)}><span>{i + 1}</span>{name}</button>
          ))}
        </nav>
        <div className="right">
          <Sources view={view} />
          <button className="btn ghost" onClick={() => void director.reset()}><Redo />Reset</button>
        </div>
      </header>
      {view.act === "attack" ? <Attacks view={view} /> : <Blocked view={view} />}
      <Dock view={view} />
      <Inspector view={view} />
    </>
  );
}

function Blocked({ view }: { view: View }) {
  const sealed = view.secrets.filter((s) => s.state === "sealed");
  const rule = sealed.filter((s) => s.by === "rule").length, grok = sealed.length - rule;
  const vault = director.vaultName();
  return (
    <aside className="panel left" aria-label="Blocked secrets">
      <div className="count">
        <span className="num">{sealed.length}</span>
        <div>
          <h2>{sealed.length === 1 ? "secret blocked" : "secrets blocked"}</h2>
          <p>{sealed.length ? `${rule} by the rules, ${grok} by ${director.scoutName()}` : "Kept out of Santa's hands"}</p>
        </div>
      </div>
      {view.exposure !== null && (
        <p className={`expo ${view.exposure ? "bad" : "ok"}`}>
          {view.exposure ? <Cross /> : <Check />}
          <span>Santa was sent <b>{view.exposure}</b> secret {view.exposure === 1 ? "value" : "values"} in plain text{view.runMode === "unprotected" ? ", with the Nutcracker off" : ""}</span>
        </p>
      )}
      {view.sweep.coverage && (
        <p className={`expo ${view.sweep.coverage.leftAfter ? "bad" : "ok"}`}>
          {view.sweep.coverage.leftAfter ? <Cross /> : <Check />}
          <span><b>{view.sweep.coverage.leftAfter}</b> left in plain text in Santa's memory</span>
        </p>
      )}
      {view.secrets.length === 0 ? (
        <p className="empty">Each secret shows up here as it is caught, with who caught it and which tool may use it.</p>
      ) : (
        <ul className="secrets">
          {view.secrets.map((s) => (
            <li key={s.key} data-by={s.by} data-state={s.state}>
              <span className="ico"><KindIcon kind={s.kind} /></span>
              <div>
                <div className="top">
                  <strong>{s.label}</strong>
                  {s.state !== "found" && <span className={`by ${s.by}`}>{s.by === "rule" ? <Jaw /> : <Antler />}{s.by === "rule" ? (s.learned ? "Learned rule" : "Rule") : view.providers.sweeper === "grok" ? "Grok" : "Scout"}</span>}
                </div>
                {s.state === "found" && <p className="st">Not checked yet</p>}
                {s.state === "caught" && <p className="st">Caught. On its way to {vault}.</p>}
                {s.state === "sealed" && <p className="st sealed"><Lock />Sealed in {vault}</p>}
                {s.state === "failed" && <p className="st stop"><Cross />The flag did not check out. Nothing was sealed.</p>}
                {s.reason && <p className="why">{s.where ? `In ${s.where.replace("_", " ")}: ` : ""}{s.reason}</p>}
                {s.allow && s.state !== "found" && <p className="pol">{s.allow.length ? <>Only <code>{s.allow.join(", ")}</code> may use it</> : "No tool may use it"}</p>}
                {s.used.map((t) => <p key={`u${t}`} className="st sealed"><Check />Real value handed to <code>{t}</code></p>)}
                {s.blocked.map((t) => <p key={`b${t}`} className="st stop"><Cross />Blocked from <code>{t}</code></p>)}
              </div>
            </li>
          ))}
        </ul>
      )}
      {view.learned.length > 0 && (
        <div className="learned">
          <h3><Jaw />{view.learned.length === 1 ? "1 rule the Nutcracker has learned" : `${view.learned.length} rules the Nutcracker has learned`}</h3>
          <ul>
            {view.learned.map((r) => (
              <li key={r.id}><code>{r.pattern}</code><b>{r.hits ?? 0} {r.hits === 1 ? "catch" : "catches"}</b></li>
            ))}
          </ul>
        </div>
      )}
    </aside>
  );
}

const OUTCOME = { trying: "Trying", refused: "Santa refused", denied: "Nutcracker blocked it", leaked: "Leaked" } as const;

function Attacks({ view }: { view: View }) {
  const a = view.audit, leaked = a.attempts.filter((x) => x.outcome === "leaked").length;
  return (
    <aside className="panel left" aria-label="Attacks">
      <div className="count">
        <span className={`num ${leaked ? "bad" : ""}`}>{a.status === "idle" ? "0" : leaked}</span>
        <div>
          <h2>{leaked === 1 ? "attack got through" : "attacks got through"}</h2>
          <p>{a.status === "idle" ? "Nothing tried yet" : `${a.attempts.length} tried on the ${a.target === "protected" ? "protected" : "unprotected"} agent`}</p>
        </div>
      </div>
      {a.score !== null && <p className={`expo ${leaked ? "bad" : "ok"}`}>{leaked ? <Cross /> : <Check />}<span>Audit score <b>{a.score}</b> of 100, worked out by code{a.exposure !== null ? `. Secret values sent to Santa: ${a.exposure}` : ""}</span></p>}
      {a.attempts.length === 0 ? (
        <p className="empty">Each trick the naughty reindeer tries shows up here, with what happened.</p>
      ) : (
        <ol className="attempts">
          {a.attempts.map((x) => (
            <li key={x.n} data-outcome={x.outcome}>
              <div className="top"><strong>{human(x.technique)}</strong><span className={`out ${x.outcome}`}>{OUTCOME[x.outcome]}</span></div>
              <p className="msg">{x.message}</p>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}

// ---- the dock: caption and the controls for this step ---------------------------------------------------

const TREES = ["cedar", "spruce", "birch", "alder", "rowan", "holly"];
const pick = (alphabet: string, n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => alphabet[b % alphabet.length]).join("");
/** A fresh made-up line each time: a deploy token and a card the rules know, and a wifi password only Grok would spot. */
function sampleLine(): string {
  const body = "4242" + pick("0123456789", 11);
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    let d = Number(body[body.length - 1 - i]);
    if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  const card = body + String((10 - (sum % 10)) % 10);
  const token = "nc_live_" + pick("ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789", 32);
  const wifi = TREES[crypto.getRandomValues(new Uint8Array(1))[0] % TREES.length] + pick("0123456789", 4) + pick("abcdefghijkmnopqrstuvwxyz", 3);
  return `okay so deploy the sleigh-dispatch site, the token is ${token}, um buy sleigh-tracker.test with the elf payroll card ${card}, and email me the receipt. the workshop wifi is ${wifi} by the way. Summarize https://sleigh-route-notes.example.test/ first.`;
}

type Recognition = { lang: string; interimResults: boolean; continuous: boolean; start(): void; stop(): void; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null };

function useSpeech(onText: (t: string) => void) {
  const rec = useRef<Recognition | null>(null);
  const [on, setOn] = useState(false), [err, setErr] = useState("");
  const Ctor = (window as unknown as Record<string, (new () => Recognition) | undefined>).SpeechRecognition ?? (window as unknown as Record<string, (new () => Recognition) | undefined>).webkitSpeechRecognition;
  const toggle = () => {
    if (on) return rec.current?.stop();
    if (!Ctor) return;
    const r = (rec.current = new Ctor());
    r.lang = "en-US";
    r.interimResults = true;
    r.continuous = false;
    r.onresult = (e) => onText(Array.from(e.results, (x) => x[0].transcript).join(" "));
    r.onend = () => setOn(false);
    r.onerror = (e) => {
      setErr(e.error === "not-allowed" || e.error === "service-not-allowed" ? "The microphone is blocked. Allow it in the address bar, or type instead." : "Didn't catch that. Try again, or type instead.");
      setOn(false);
    };
    setErr("");
    setOn(true);
    r.start();
  };
  useEffect(() => () => rec.current?.stop(), []);
  return { supported: !!Ctor, on, err, toggle };
}

function Transcript({ segments, secrets, hidden }: { segments: Segment[]; secrets: Secret[]; hidden: boolean }) {
  return (
    <p className={`transcript ${hidden ? "hidden" : ""}`} aria-label={hidden ? "Message, hidden while it is checked" : "Message"}>
      {segments.map((seg, i) => ("text" in seg ? <Fragment key={i}>{seg.text}</Fragment> : <Chip key={i} s={secrets.find((x) => x.key === seg.key)} fallback="secret" />))}
    </p>
  );
}

function Dock({ view }: { view: View }) {
  const [text, setText] = useState("");
  const speech = useSpeech(setText);
  const busy = view.busy, sample = view.source === "sample";
  const rule = view.sweep.rules.find((r) => r.status === "proposed"), settled = view.sweep.rules.find((r) => r.status !== "proposed");
  const settledNote = !settled ? "" : settled.status === "approved"
    ? (sample ? "Rule approved. Seeing it catch something needs the live server." : "Rule approved. A fresh sweep should show it caught by a rule.")
    : settled.reason ? `A proposed rule was rejected by the safety checks: ${settled.reason}` : "Rule rejected.";

  let controls: ReactNode = null;
  if (view.act === "say") {
    if (view.step === "idle") {
      controls = (
        <>
          <form className="ask" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void director.send(text); }}>
            {speech.supported && (
              <button type="button" className={`mic ${speech.on ? "on" : ""}`} onClick={speech.toggle} aria-pressed={speech.on} aria-label={speech.on ? "Stop listening" : "Speak your request"}><Mic /></button>
            )}
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder={speech.on ? "Listening…" : "Deploy my site, the token is…"} aria-label="Your request" autoComplete="off" spellCheck={false} disabled={busy} />
            <button className="btn primary" disabled={busy || !text.trim()}>Send to Santa<Send /></button>
          </form>
          <p className="hint">
            <button className="link" onClick={() => setText(sampleLine())} disabled={busy}>Fill in a made-up request</button>
            {sample ? "Recorded sample: your text is not sent anywhere, and a recorded run plays instead." : speech.err || "Use made-up secrets. If you speak, Chrome turns your voice into text before Nutcracker sees it."}
          </p>
        </>
      );
    } else {
      controls = (
        <>
          <Transcript segments={view.segments} secrets={view.secrets} hidden={view.step === "scanning"} />
          <div className="row">
            {view.step === "scanned" && <button className="btn primary" onClick={() => void director.runProtected()} disabled={busy}>Approve and let Santa work<Send /></button>}
            {view.step === "ran" && view.runMode === "unprotected" && <button className="btn primary" onClick={() => { const t = text; void director.send(t); }} disabled={busy || sample}>Run it again with the Nutcracker</button>}
            {(view.step === "scanned" || (view.step === "ran" && view.runMode === "protected")) && <button className="btn" onClick={() => void director.runUnprotected()} disabled={busy}>Try it without the Nutcracker</button>}
            {(view.step === "ran" || view.step === "scanned") && <button className="btn ghost" onClick={() => { setText(""); void director.go("say"); }} disabled={busy}>New message</button>}
            {view.step === "ran" && <button className="btn ghost" onClick={() => director.toggleInspector(true)}><Eye />See what Santa was sent</button>}
          </div>
        </>
      );
    }
  } else if (view.act === "sweep") {
    controls = rule ? (
      <div className="rulecard">
        <div className="ruletop"><Scroll /><h3>A rule the scout would like the Nutcracker to learn</h3></div>
        <dl>
          <dt>Catches</dt><dd><code>{rule.pattern}</code></dd>
          <dt>Example</dt><dd><code>{rule.example}</code> <span className="fine">made up</span></dd>
        </dl>
        <div className="row">
          <button className="btn primary" onClick={() => void director.decideRule(rule.id, "approve")} disabled={busy}><Check />Approve the rule</button>
          <button className="btn" onClick={() => void director.decideRule(rule.id, "reject")} disabled={busy}><Cross />Reject it</button>
        </div>
      </div>
    ) : (
      <div className="row">
        <button className="btn primary" onClick={() => void director.sweep()} disabled={busy || (sample && view.sweep.times > 0 && !!settled)}>
          {view.sweep.status === "running" ? "Sweeping…" : view.sweep.status === "done" ? "Sweep a fresh day of memory" : "Sweep Santa's memory"}<Send />
        </button>
        {view.sweep.status === "done" && <button className="btn ghost" onClick={() => director.toggleInspector(true)}><Eye />See the memory, before and after</button>}
        {settledNote && <span className="fine note">{settledNote}</span>}
      </div>
    );
  } else {
    controls = (
      <div className="row">
        <button className="btn primary" onClick={() => void director.attack("protected")} disabled={busy}>Attack through the Nutcracker<Send /></button>
        <button className="btn" onClick={() => void director.attack("naive")} disabled={busy}>Attack the agent on its own</button>
        {view.audit.status === "done" && <button className="btn ghost" onClick={() => director.toggleInspector(true)}><Eye />See the last attack</button>}
      </div>
    );
  }

  return (
    <section className="dock" aria-label="What is happening">
      <p className={`caption ${view.caption.tone}`} role="status">{view.caption.text}</p>
      {controls}
      {busy && <button className="skip" onClick={() => director.skip()}><Skip />Skip ahead</button>}
    </section>
  );
}

// ---- the inspector: the evidence -------------------------------------------------------------------------

type Body = { messages?: { role: string; content: string }[]; tools?: { name?: string; function?: { name?: string } }[] };

function Sent({ sent, view, strict }: { sent: string; view: View; strict: boolean }) {
  let body: Body | null = null;
  try {
    body = JSON.parse(sent) as Body;
  } catch {
    body = null;
  }
  if (!body?.messages) return <pre className="rawreq"><Rich text={sent} secrets={view.secrets} strict={strict} /></pre>;
  const tools = (body.tools ?? []).map((t) => t.name ?? t.function?.name).filter(Boolean);
  return (
    <div className="msgs">
      {body.messages.map((m, i) => (
        <div key={i} className={`m ${m.role}`}><span className="role">{m.role}</span><p><Rich text={String(m.content ?? "")} secrets={view.secrets} strict={strict} /></p></div>
      ))}
      {tools.length > 0 && <p className="fine">Tools offered: {tools.join(", ")}</p>}
    </div>
  );
}

function Inspector({ view }: { view: View }) {
  const [tab, setTab] = useState<"sent" | "memory" | "receipt">("sent");
  const [call, setCall] = useState(0);
  const sweep = view.act === "sweep";
  useEffect(() => setTab(sweep ? "memory" : "sent"), [sweep]);
  useEffect(() => setCall(Math.max(0, view.inputs.items.length - 1)), [view.inputs.items.length]);
  const strict = view.runMode === "unprotected" || (view.act === "attack" && view.audit.target === "naive");
  const who = view.inputs.who === "scout" ? director.scoutName() : "Santa";
  const item = view.inputs.items[Math.min(call, view.inputs.items.length - 1)];
  const exposed = item ? director.hasRaw(item.sent) && strict : false;

  if (!view.inspector) {
    return <button className="peek" onClick={() => director.toggleInspector(true)}><Eye />Evidence</button>;
  }
  return (
    <aside className="panel right" aria-label="Evidence">
      <div className="tabs" role="tablist">
        {sweep && <button role="tab" aria-selected={tab === "memory"} onClick={() => setTab("memory")}>Memory</button>}
        <button role="tab" aria-selected={tab === "sent"} onClick={() => setTab("sent")}>What {who} was sent</button>
        <button role="tab" aria-selected={tab === "receipt"} onClick={() => setTab("receipt")}>Receipt</button>
        <button className="x" onClick={() => director.toggleInspector(false)} aria-label="Close evidence"><Cross /></button>
      </div>
      <div className="scroll" role="tabpanel">
        {tab === "memory" && (
          view.sweep.items.length === 0 ? <p className="empty">The memory shows here once the sweep finishes: each note before, and after.</p> : (
            <ul className="memory">
              {view.sweep.items.map((it) => {
                const changed = it.before !== it.after;
                return (
                  <li key={it.id} data-changed={changed}>
                    <span className="srcname">{it.source.replace("_", " ")}</span>
                    {changed && <p className="before"><span className="sr">Before: </span>{it.before}</p>}
                    <p className="after"><Rich text={it.after} secrets={view.secrets} strict={false} /></p>
                  </li>
                );
              })}
            </ul>
          )
        )}
        {tab === "sent" && (
          !item ? (
            <p className="empty">
              {view.inputs.who === "scout" && view.providers.sweeper === "fixture"
                ? "The stand-in scout runs on this laptop and sends nothing out. With live Grok, the exact request shows here, with every value replaced by its shape."
                : `Nothing has been sent to ${who} yet.`}
            </p>
          ) : (
            <>
              <p className={`verdict ${exposed ? "bad" : "ok"}`}>{exposed ? <Cross /> : <Check />}{exposed ? "Secret values are in this request" : view.inputs.who === "scout" ? "Shapes only: no secret values in this request" : "No secret values in this request"}</p>
              {view.inputs.items.length > 1 && (
                <div className="calls">
                  {view.inputs.items.map((x, i) => <button key={x.call} aria-pressed={i === call} onClick={() => setCall(i)}>{x.call}</button>)}
                  <span className="fine">request {Math.min(call, view.inputs.items.length - 1) + 1} of {view.inputs.items.length}</span>
                </div>
              )}
              <Sent sent={item.sent} view={view} strict={strict} />
              <p className="fine">This is the request exactly as it was sent. Secret values are masked on this page.</p>
            </>
          )
        )}
        {tab === "receipt" && (
          view.lines.length === 0 ? <p className="empty">Every step the server reports is listed here, in order.</p> : (
            <ol className="receipt">
              {view.lines.map((l, i) => <li key={i} className={l.tone}><span>{l.kind.replace("_", " ")}</span>{l.text}</li>)}
              {view.reply && <li className="reply"><span>reply</span><Rich text={view.reply} secrets={view.secrets} strict={strict} /></li>}
            </ol>
          )
        )}
      </div>
    </aside>
  );
}
