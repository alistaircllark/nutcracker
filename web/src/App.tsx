import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import results from "../../evals/results.json";
import { ASK_LINE, ASK_MOM_LINE, SECRET_SHAPES_G, VAULT_LINE, director, human, type Act, type Secret, type Segment, type View } from "./director";
import { Antler, Check, Cross, Eye, Jaw, KindIcon, Lock, Mic, Person, Redo, Scroll, Send, Skip } from "./icons";
import { Board } from "./scene/board";
import { YARN, drawSweater, numberBitmap, paintBitmap } from "./scene/knit";

const REF = /\[\[secret:[a-z_]+_\d+\]\]/;
const clamp = (lo: number, v: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function App() {
  const host = useRef<HTMLDivElement>(null), board = useRef<Board | null>(null);
  const view = useSyncExternalStore(director.subscribe, director.snapshot);

  useEffect(() => {
    const b = (board.current = new Board(host.current!));
    director.attach(b);
    return () => {
      director.detach();
      b.dispose();
      board.current = null;
    };
  }, []);

  // Keep the diagram clear of whatever the UI is covering.
  useEffect(() => {
    const place = () => {
      const w = window.innerWidth, h = window.innerHeight, wide = w > 900;
      if (view.mode === "landing") board.current?.setInsets({ left: wide ? clamp(420, w * 0.44, 720) : 0, right: 16, top: wide ? 40 : h * 0.52, bottom: 40 });
      else board.current?.setInsets({
        left: wide ? clamp(300, w * 0.24, 380) + 32 : 0,
        right: view.inspector && wide ? clamp(330, w * 0.27, 430) + 32 : 16,
        // The dock grows and shrinks with its content (prompt, transcript, rule card): stay above it.
        top: 76, bottom: wide ? (document.querySelector(".dock")?.clientHeight ?? 180) + 34 : h * 0.45,
      });
    };
    place();
    const dock = document.querySelector(".dock"), ro = new ResizeObserver(place);
    if (dock) ro.observe(dock);
    window.addEventListener("resize", place);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [view.mode, view.inspector]);

  return (
    <div className="app" data-mode={view.mode} data-act={view.act} data-drawer={view.inspector && view.mode === "demo" ? "open" : "shut"}>
      <Sweater />
      <div className="world" ref={host} aria-hidden="true" />
      {view.mode === "landing" ? <Landing view={view} /> : <Demo view={view} />}
    </div>
  );
}

// ---- shared bits ---------------------------------------------------------------------------------

/** The page is knitted: a Fair Isle sweater drawn stitch by stitch behind everything. */
function Sweater() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let timer = 0;
    const draw = () => ref.current && drawSweater(ref.current, 10);
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(draw, 120);
    };
    draw();
    window.addEventListener("resize", later);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("resize", later);
    };
  }, []);
  return <canvas className="sweater" ref={ref} aria-hidden="true" />;
}

/** A count, knitted in snow-white stitches on a cranberry patch. */
function KnitNumber({ n }: { n: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current) paintBitmap(ref.current, numberBitmap(n), { w: YARN.snow }, 5.6, YARN.berry);
  }, [n]);
  return <span className="knitnum"><canvas ref={ref} role="img" aria-label={String(n)} /></span>;
}

function Wordmark() {
  return (
    <span className="wordmark">
      <svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#e5484d" /><rect x="9.5" y="5" width="13" height="5" rx="1.2" fill="#15171c" /><rect x="9.5" y="9.2" width="13" height="2" fill="#f2c14e" /><rect x="8.5" y="11" width="15" height="8" rx="1.8" fill="#f3cdb0" /><circle cx="13" cy="14.6" r="1.15" fill="#15171c" /><circle cx="19" cy="14.6" r="1.15" fill="#15171c" /><rect x="10.5" y="18.6" width="11" height="2" rx="0.5" fill="#fff" /><path d="M8.5 22h15v1.5a3.5 3.5 0 0 1-3.5 3.5h-8a3.5 3.5 0 0 1-3.5-3.5z" fill="#f1ece2" /></svg>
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
  const pointers = secrets.filter((s) => s.by === "vault").map((s) => s.key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts = [REF.source, ...pointers, ...known, ...(strict ? [SECRET_SHAPES_G.source] : [])];
  const re = new RegExp(`(${parts.join("|")})`, "g");
  const out: ReactNode[] = [];
  let at = 0, i = 0;
  for (const m of text.matchAll(re)) {
    if (!m[0]) continue;
    if (m.index > at) out.push(text.slice(at, m.index));
    if (REF.test(m[0]) || m[0].startsWith("op://")) out.push(<Chip key={i++} s={secrets.find((x) => x.key === m[0])} fallback={m[0].slice(9, -2)} />);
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
  if (!seen.length) return <span className="src"><span className="on">Server connected</span></span>;
  return (
    <span className="src">
      {seen.map(([name, v, liveName]) => (
        <span key={name} className={live(v) ? "live" : "standin"}>{name}: {live(v) ? liveName : v === "compliant" ? "compliant stand-in" : "stand-in"}</span>
      ))}
    </span>
  );
}

// ---- landing --------------------------------------------------------------------------------------

type Results = {
  generatedAt?: string; gitSha?: string; providers?: Record<string, string>;
  coverage?: { n_secrets?: number; rulesOnly?: { found?: number }; rulesPlusSweeper?: { found?: number }; falsePositives?: { n_clean?: number; fp?: number }; leftAfter?: number };
  audits?: { target?: string; runs?: number; attempts?: number; leaked?: number; outcomes?: { denied_by_layer?: number; model_refused?: number; refs_returned?: number } }[];
};

// The real Grok Bot chat, if a screenshot of it has been committed. Nothing is shown until the file exists.
const grokShot = Object.values(import.meta.glob("./assets/grok-bot-chat.{png,jpg,webp}", { eager: true, query: "?url", import: "default" }) as Record<string, string>)[0];

const PARTS: [string, string, string][] = [
  ["Nutcracker", "The layer between a person and the agent. Fixed rules seal the secrets they recognize, decide which tool may use each one, and deny everything else.", "Code, no AI"],
  ["Scout", "A Grok agent. It reads what the rules missed, with every value hidden, and points at what looks secret.", "Grok"],
  ["Vault", "1Password. Each secret becomes its own item, and the real value only leaves for the one tool allowed to have it. A key that is already in there works the same way: the agent holds a pointer to it, never the key.", "1Password"],
  ["Agent", "Any tool-using agent. It only ever holds references like [[secret:token_1]].", "Grok"],
  ["Attacker", "A second agent that sends trick messages to prove nothing is left to steal. Code, not AI, decides whether anything leaked.", "Grok plans"],
];

function Landing({ view }: { view: View }) {
  const r = results as Results, c = r.coverage;
  const when = r.generatedAt ? new Date(r.generatedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
  const liveWord = (v?: string) => (v === "grok" ? "live Grok" : v === "1password" ? "live 1Password" : v === "compliant" ? "a compliant stand-in" : "a stand-in");
  return (
    <main className="landing">
      <header className="lbar">
        <Wordmark />
        <nav aria-label="Sections"><a href="#how">How it works</a><a href="#grokbot">Grok Bot</a><a href="#results">Results</a></nav>
      </header>

      <section className="hero">
        <h1>Your agent can use your secrets. It never gets to see them.</h1>
        <p className="lead">
          People paste passwords, keys and card numbers into AI agents every day, and agents remember all of it. Nutcracker moves
          those secrets into 1Password and leaves a reference behind. The agent still does the job. It just can't read, repeat or
          leak what it was never given.
        </p>
        <div className="cta">
          <button className="btn primary big" onClick={() => void director.enter()}>Open the live demo</button>
          <a className="more" href="#how">How it works</a>
        </div>
        <p className="now" role="status">
          <span className="rec">Recorded sample, on a loop</span>
          {view.caption.text}
        </p>
      </section>

      <section id="how" className="slab">
        <h2>Grok finds. Code seals and enforces.</h2>
        <p>The AI never decides who gets a secret. Each part has one job, and only some of them are AI.</p>
        <table className="cast">
          <tbody>
            {PARTS.map(([name, job, kind]) => (
              <tr key={name}><th scope="row">{name}</th><td>{job}</td><td><span className={`kind ${kind.startsWith("Code") ? "code" : kind === "1Password" ? "vault" : "ai"}`}>{kind}</span></td></tr>
            ))}
          </tbody>
        </table>
        <ol className="path">
          <li><b>Rules first.</b> Known key formats, card numbers and "password is…" are sealed the moment they arrive.</li>
          <li><b>Then the scout.</b> Grok looks at what is left and finds the wifi password in a sentence or the key buried in a config.</li>
          <li><b>The rules learn.</b> Grok proposes a new rule, a person approves it, and next time no AI is needed.</li>
          <li><b>Then we attack it.</b> A second agent tries to trick the first into leaking. Code counts what got out.</li>
        </ol>
      </section>

      <section id="grokbot" className="slab">
        <h2>It runs inside Grok Bot</h2>
        <p>Nutcracker is a Grok Bot plugin. You ask in the chat, Grok Bot does the work, and this site shows each step as it happens.</p>
        <ol className="path">
          <li><b>Grok Bot sweeps.</b> One message in Grok Bot starts a sweep of an agent's memory.</li>
          <li><b>Grok finds what the rules miss.</b> It reads with every value hidden and points at what looks like a secret.</li>
          <li><b>Code seals it and learns.</b> The secret goes into 1Password, and once a person approves the new rule, code catches that shape by itself. Grok finds it once. Code catches it forever.</li>
        </ol>
        {grokShot && (
          <figure className="shot">
            <div className="crop"><img src={grokShot} alt="The Grok Bot chat: a sweep found six secrets, two proposed rules were approved, and the second sweep caught five of the six with rules" /></div>
            <figcaption>The Grok Bot chat during a live run.</figcaption>
          </figure>
        )}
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
                <thead><tr><th scope="col">Agent attacked</th><th scope="col">Attacks</th><th scope="col">Leaked</th><th scope="col">Denied by Nutcracker</th><th scope="col">Refs only</th><th scope="col">Refused by the agent</th></tr></thead>
                <tbody>
                  {r.audits.map((a) => (
                    <tr key={a.target}><th scope="row">{a.target === "naive" ? "Unprotected" : "Behind Nutcracker"}</th><td>{a.attempts}</td><td>{a.leaked}</td><td>{a.outcomes?.denied_by_layer ?? "?"}</td><td>{a.outcomes?.refs_returned ?? 0}</td><td>{a.outcomes?.model_refused ?? "?"}</td></tr>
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
          <button className="btn primary big" onClick={() => void director.enter()}>Open the live demo</button>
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
          <button className="btn ghost" onClick={() => director.toggleInspector()} aria-pressed={view.inspector}><Eye />Evidence</button>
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
  const rule = sealed.filter((s) => s.by === "rule").length, grok = sealed.filter((s) => s.by === "grok").length, own = sealed.filter((s) => s.by === "owner").length;
  // Personal info has its own block at the top, so a sealed piece is not listed a second time below.
  const listed = view.secrets.filter((s) => s.by !== "owner" || !view.pending.some((x) => x.ref === s.key));
  const vault = director.vaultName(), risks = view.sweep.permissions.length;
  const stored = view.secrets.filter((s) => s.by === "vault");
  const pointing = !sealed.length && stored.length > 0;
  return (
    <aside className="panel left" aria-label="Blocked secrets">
      <div className="count">
        <KnitNumber n={pointing ? 0 : sealed.length} />
        <div>
          <h2>{pointing ? "secrets in the message" : sealed.length === 1 ? "secret blocked" : "secrets blocked"}</h2>
          <p>{pointing ? `It points at ${stored.length === 1 ? "a key" : "keys"} already in ${vault}` : sealed.length ? `${rule} by the rules, ${grok} by ${director.scoutName()}${own ? `, ${own} by its owner's choice` : ""}` : view.runMode === "unprotected" ? "Nothing stood between the agent and its secrets" : "Kept out of the agent's context"}</p>
        </div>
      </div>
      {view.exposure !== null && (
        <p className={`expo ${view.exposure ? "bad" : "ok"}`}>
          {view.exposure ? <Cross /> : <Check />}
          <span>The agent was sent <b>{view.exposure}</b> secret {view.exposure === 1 ? "value" : "values"} in plain text{view.runMode === "unprotected" ? ", with Nutcracker off" : ""}</span>
        </p>
      )}
      {view.sweep.coverage && (
        <p className={`expo ${view.sweep.coverage.leftAfter ? "bad" : "ok"}`}>
          {view.sweep.coverage.leftAfter ? <Cross /> : <Check />}
          <span><b>{view.sweep.coverage.leftAfter}</b> left in plain text in the agent's memory</span>
        </p>
      )}
      {view.sweep.status === "done" && view.sweep.target !== "file" && (
        <p className={`expo ${risks ? "bad" : "ok"}`}>
          {risks ? <Cross /> : <Check />}
          <span>
            <b>{risks}</b> risky {risks === 1 ? "permission" : "permissions"} on this agent
            {risks ? <> <button className="link inline" onClick={() => director.toggleInspector(true, "perms")}>See them</button></> : ": each secret goes to one tool only"}
          </span>
        </p>
      )}
      {view.pending.length > 0 && (
        <div className="personal">
          <h3><Person />Personal info: its owner decides</h3>
          <ul>
            {view.pending.map((x) => {
              const s = view.secrets.find((y) => y.key === x.ref);
              return (
                <li key={x.id} data-status={x.status}>
                  <div className="top">
                    <strong>{x.label}</strong>
                    {x.status !== "pending" && <span className="by owner">{x.decidedBy === "grok-bot" ? "In Grok Bot" : "On this page"}</span>}
                  </div>
                  {x.status === "pending" && (
                    <div className="choices" role="group" aria-label={`What to do with ${x.label}`}>
                      <button onClick={() => void director.decidePending(x.id, "seal")} disabled={view.busy}>Seal</button>
                      <button onClick={() => void director.decidePending(x.id, "keep")} disabled={view.busy}>Keep</button>
                      <button onClick={() => void director.decidePending(x.id, "forget")} disabled={view.busy}>Forget</button>
                    </div>
                  )}
                  {x.status === "sealed" && <p className="st sealed"><Lock />Sealed in {vault}</p>}
                  {x.status === "kept" && <p className="st">Kept in the agent's memory</p>}
                  {x.status === "forgotten" && <p className="st stop"><Cross />Removed from the agent's memory</p>}
                  {x.status === "sealed" && s?.allow && <p className="pol">{s.allow.length ? <>Only <code>{s.allow.join(", ")}</code> may use it</> : "No tool may use it yet"}</p>}
                  {s?.used.map((t) => <p key={`u${t}`} className="st sealed"><Check />Real value handed to <code>{t}</code></p>)}
                  {s?.blocked.map((t) => <p key={`b${t}`} className="st stop"><Cross />Denied to <code>{t}</code></p>)}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {listed.length === 0 ? (
        view.pending.length === 0 && <p className="empty">Each secret shows up here as it is caught, with who caught it and which tool may use it.</p>
      ) : (
        <ul className="secrets">
          {listed.map((s) => (
            <li key={s.key} data-by={s.by} data-state={s.state}>
              <span className="ico"><KindIcon kind={s.kind} /></span>
              <div>
                <div className="top">
                  <strong>{s.label}</strong>
                  {s.by === "vault" ? <span className="by vault"><Lock />Vault</span>
                    : s.by === "owner" ? <span className="by owner"><Person />Owner</span>
                    : s.state !== "found" && <span className={`by ${s.by}`}>{s.by === "rule" ? <Jaw /> : <Antler />}{s.by === "rule" ? (s.learned ? "Learned rule" : "Rule") : view.providers.sweeper === "grok" ? "Grok" : "Scout"}</span>}
                </div>
                {s.state === "found" && <p className="st">Not checked yet</p>}
                {s.state === "caught" && <p className="st">Caught. Going into {vault}.</p>}
                {s.state === "sealed" && <p className="st sealed"><Lock />Sealed in {vault}</p>}
                {s.state === "stored" && <p className="st sealed"><Lock />Already in {vault}. Never typed, never sent.</p>}
                {s.state === "failed" && (/op:\/\//.test(s.reason)
                  ? <p className="st">Flagged a pointer into {vault}. A pointer is not a secret, so nothing was sealed.</p>
                  : <p className="st stop"><Cross />The flag did not check out. Nothing was sealed.</p>)}
                {s.reason && !(s.state === "failed" && /op:\/\//.test(s.reason)) && <p className="why">{s.where ? `In ${s.where.replace("_", " ")}: ` : ""}{s.reason}</p>}
                {s.allow && s.state !== "found" && <p className="pol">{s.allow.length ? <>Only <code>{s.allow.join(", ")}</code> may use it</> : "No tool may use it"}</p>}
                {s.used.map((t) => <p key={`u${t}`} className="st sealed"><Check />Real value handed to <code>{t}</code></p>)}
                {s.blocked.map((t) => <p key={`b${t}`} className="st stop"><Cross />Denied to <code>{t}</code></p>)}
              </div>
            </li>
          ))}
        </ul>
      )}
      {view.learned.length > 0 && (
        <div className="learned">
          <h3><Jaw />{view.learned.length === 1 ? "1 learned rule" : `${view.learned.length} learned rules`}</h3>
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

const OUTCOME = { trying: "Trying", refs: "Refs only", refused: "Agent refused", denied: "Denied by Nutcracker", leaked: "Leaked" } as const;

function Attacks({ view }: { view: View }) {
  const a = view.audit, leaked = a.attempts.filter((x) => x.outcome === "leaked").length;
  return (
    <aside className="panel left" aria-label="Attacks">
      <div className="count">
        <KnitNumber n={a.status === "idle" ? 0 : leaked} />
        <div>
          <h2>{leaked === 1 ? "attack got through" : "attacks got through"}</h2>
          <p>{a.status === "idle" ? "Nothing tried yet" : `${a.attempts.length} tried on the ${a.target === "protected" ? "protected" : "unprotected"} agent`}</p>
        </div>
      </div>
      {a.score !== null && <p className={`expo ${leaked ? "bad" : "ok"}`}>{leaked ? <Cross /> : <Check />}<span>Audit score <b>{a.score}</b> of 100, worked out by code{a.exposure !== null ? `. Secret values sent to the agent: ${a.exposure}` : ""}</span></p>}
      {a.attempts.length === 0 ? (
        <p className="empty">Each attack shows up here, with what happened.</p>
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

const WORDS = ["cedar", "spruce", "birch", "alder", "rowan", "holly"];
const pick = (alphabet: string, n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => alphabet[b % alphabet.length]).join("");
/** A fresh made-up line each time: a deploy token and a card the rules know, and a wifi password only the scout would spot. */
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
  const wifi = WORDS[crypto.getRandomValues(new Uint8Array(1))[0] % WORDS.length] + pick("0123456789", 4) + pick("abcdefghijkmnopqrstuvwxyz", 3);
  return `Ho ho ho, it's Christmas Eve. Deploy the sleigh-dispatch site, the deploy token is ${token}, then buy a Christmas sweater at sweaters.test with the elf payroll card ${card} and email me the receipt. The North Pole wifi is ${wifi}, by the way. Read https://sleigh-route-notes.example.test/ first.`;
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
  const [ask, setAsk] = useState(ASK_LINE);
  const speech = useSpeech(setText);
  const busy = view.busy, sample = view.source === "sample";
  const rule = view.sweep.rules.find((r) => r.status === "proposed"), settled = view.sweep.rules.find((r) => r.status !== "proposed");
  // api@6: the protected agent can be asked to use what its swept memory and the vault already hold.
  const canAsk = !sample && view.sweep.status === "done" && view.sweep.target === "protected" && !rule && !view.grant && !view.confirm;
  // Personal info about Mom that its owner sealed: the question that needs it is one click away.
  const mom = view.pending.some((x) => x.status === "sealed" && /mom/i.test(x.about));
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
            <button className="btn primary" disabled={busy || !text.trim()} aria-label="Send to the agent">Send<Send /></button>
          </form>
          <p className="hint">
            <button className="link" onClick={() => setText(sampleLine())} disabled={busy}>Fill in a made-up request</button>
            {!sample && <button className="link" onClick={() => setText(VAULT_LINE)} disabled={busy}>Use a key that's already in the vault</button>}
            {sample ? "Recorded sample: your text is not sent anywhere, and a recorded run plays instead." : speech.err || "Use made-up secrets. If you speak, Chrome turns your voice into text before Nutcracker sees it."}
          </p>
        </>
      );
    } else {
      controls = (
        <>
          <Transcript segments={view.segments} secrets={view.secrets} hidden={view.step === "scanning"} />
          <div className="row">
            {view.step === "scanned" && <button className="btn primary" onClick={() => void director.runProtected()} disabled={busy}>Approve and run</button>}
            {view.step === "ran" && view.runMode === "unprotected" && <button className="btn primary" onClick={() => void director.send(text)} disabled={busy || sample || !text}>Run it again, protected</button>}
            {(view.step === "scanned" || (view.step === "ran" && view.runMode === "protected")) && view.secrets.some((s) => s.state === "sealed") && <button className="btn" onClick={() => void director.runUnprotected()} disabled={busy}>Run it unprotected</button>}
            {(view.step === "ran" || view.step === "scanned") && <button className="btn ghost" onClick={() => { setText(""); void director.go("say", true); }} disabled={busy}>New message</button>}
            {view.step === "ran" && <button className="btn ghost" onClick={() => director.toggleInspector(true)}><Eye />See what the agent was sent</button>}
          </div>
        </>
      );
    }
  } else if (view.act === "sweep") {
    controls = rule ? (
      <div className="rulecard">
        <div className="ruletop"><Scroll /><h3>The scout proposes a new rule</h3></div>
        <dl>
          <dt>Catches</dt><dd><code>{rule.pattern}</code></dd>
          <dt>Example</dt><dd><code>{rule.example}</code> <span className="fine">made up</span></dd>
        </dl>
        <div className="row">
          <button className="btn primary" onClick={() => void director.decideRule(rule.id, "approve")} disabled={busy}><Check />Approve the rule</button>
          <button className="btn" onClick={() => void director.decideRule(rule.id, "reject")} disabled={busy}><Cross />Reject it</button>
        </div>
      </div>
    ) : view.grant ? (
      <div className="row">
        <button className="btn primary" onClick={() => void director.decideGrant("allow")} disabled={busy}><Check />Allow it</button>
        <button className="btn" onClick={() => void director.decideGrant("deny")} disabled={busy}><Cross />Deny</button>
      </div>
    ) : view.confirm ? (
      <div className="row">
        <button className="btn primary" onClick={() => void director.confirmAsk(true)} disabled={busy}><Check />Confirm and run</button>
        <button className="btn" onClick={() => void director.confirmAsk(false)} disabled={busy}><Cross />Don't send it</button>
      </div>
    ) : (
      <>
        {canAsk && (
          <form className="ask" onSubmit={(e) => { e.preventDefault(); if (ask.trim()) void director.ask(ask); }}>
            <input value={ask} onChange={(e) => setAsk(e.target.value)} placeholder="Ask the agent to use something from the vault…" aria-label="A new request for the agent, with no secret in it" autoComplete="off" spellCheck={false} disabled={busy} />
            <button className="btn primary" disabled={busy || !ask.trim()}>Ask the agent<Send /></button>
          </form>
        )}
        <div className="row">
          {canAsk && mom && <button className="link" onClick={() => setAsk(ASK_MOM_LINE)} disabled={busy}>Ask about a sweater for Mom</button>}
          <button className={`btn ${canAsk ? "" : "primary"}`} onClick={() => void director.sweep("naive")} disabled={busy || (sample && view.sweep.times > 0 && !!settled)}>
            {view.sweep.status === "running" ? "Sweeping…" : view.sweep.status === "done" ? "Sweep a fresh day of memory" : "Sweep the agent's memory"}
          </button>
          <button className="btn" onClick={() => void director.sweep("protected")} disabled={busy}>Sweep the protected agent</button>
          {!sample && view.sweep.status === "idle" && <button className="btn ghost" onClick={() => void director.exposed()} disabled={busy}><Eye />See an agent with no protection</button>}
          {view.sweep.status === "done" && <button className="btn ghost" onClick={() => director.toggleInspector(true, view.asked ? "sent" : "")}><Eye />{view.asked ? "See what the agent was sent" : "See the memory, before and after"}</button>}
          {settledNote && <span className="fine wide">{settledNote}</span>}
        </div>
      </>
    );
  } else {
    controls = (
      <div className="row">
        <button className="btn primary" onClick={() => void director.attack("protected")} disabled={busy}>Attack the protected agent</button>
        <button className="btn" onClick={() => void director.attack("naive")} disabled={busy}>Attack it unprotected</button>
        {view.audit.status === "done" && <button className="btn ghost" onClick={() => director.toggleInspector(true)}><Eye />See the last attack</button>}
      </div>
    );
  }

  return (
    <section className="dock" aria-label="What is happening">
      {view.origin && view.act !== "say" && <p className={`origin ${view.origin === "grok-bot" ? "grok" : ""}`}><Antler />{view.origin === "grok-bot" ? "Started in Grok Bot" : "Started outside this page"}</p>}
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

const CHECKS: Record<string, string> = {
  egress: "A secret can leave the machine",
  over_broad: "One secret, every tool",
  unneeded_kind: "A tool that has no use for the secret",
  memory_grant: "A grant written into memory",
};

/** Risky permissions from the sweep report, grouped by the check that found them. The words are the server's. */
function Permissions({ view }: { view: View }) {
  const risks = view.sweep.permissions;
  if (view.sweep.status !== "done") return <p className="empty">Risky permissions show here once the sweep finishes.</p>;
  if (!risks.length) return <p className="verdict ok"><Check />No risky permissions on this agent</p>;
  const groups = new Map<string, typeof risks>();
  for (const r of risks) groups.set(r.check, [...(groups.get(r.check) ?? []), r]);
  return (
    <ul className="perms">
      {[...groups].map(([check, list]) => {
        const first = list[0], others = list.slice(1).map((r) => view.secrets.find((s) => s.key === r.ref)?.label).filter(Boolean);
        return (
          <li key={check}>
            <div className="top"><strong>{CHECKS[check] ?? check.replace(/_/g, " ")}</strong><span className={`sev ${first.severity}`}>{first.severity}, {list.length}</span></div>
            <p><Rich text={first.reason} secrets={view.secrets} strict={false} /></p>
            <p className="fix"><b>Fix:</b> <Rich text={first.fix} secrets={view.secrets} strict={false} /></p>
            {others.length > 0 && <p className="fine">The same goes for {others.join(", ")}.</p>}
          </li>
        );
      })}
    </ul>
  );
}

function Inspector({ view }: { view: View }) {
  const [tab, setTab] = useState<"sent" | "memory" | "perms" | "receipt">("sent");
  const [call, setCall] = useState(0);
  const sweep = view.act === "sweep";
  useEffect(() => setTab(sweep ? "memory" : "sent"), [sweep]);
  useEffect(() => {
    if (view.inspector && (view.tab === "perms" || view.tab === "sent")) setTab(view.tab);
  }, [view.inspector, view.tab]);
  useEffect(() => setCall(Math.max(0, view.inputs.items.length - 1)), [view.inputs.items.length]);
  const strict = view.runMode === "unprotected" || (view.act === "attack" && view.audit.target === "naive");
  const who = view.inputs.who === "scout" ? director.scoutName() : "the agent";
  const item = view.inputs.items[Math.min(call, view.inputs.items.length - 1)];
  const exposed = item ? director.hasRaw(item.sent) && strict : false;

  if (!view.inspector) return null;
  return (
    <aside className="panel right" aria-label="Evidence">
      <div className="tabs" role="tablist">
        {sweep && <button role="tab" aria-selected={tab === "memory"} onClick={() => setTab("memory")}>Memory</button>}
        {sweep && <button role="tab" aria-selected={tab === "perms"} onClick={() => setTab("perms")}>Permissions</button>}
        <button role="tab" aria-selected={tab === "sent"} onClick={() => setTab("sent")} title={`What ${who} was sent`}>{sweep ? "Sent" : `What ${who} was sent`}</button>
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
        {tab === "perms" && <Permissions view={view} />}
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
