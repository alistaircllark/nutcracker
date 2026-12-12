// The only part of the extension that talks to the Nutcracker server (api@4: POST /api/scan).
// The content script can't call it directly: the page's own network rules would apply.
//
// Which server: the address saved in the popup, else the default port. If that one is down or doesn't accept
// this extension (403), the second local port is tried, so a laptop running two Nutcracker servers still works.
// The panel always shows the providers the answering server reports, so it's never unclear which one sealed.
const PORTS = ["http://127.0.0.1:8787", "http://127.0.0.1:8789"];

async function candidates() {
  const { server } = await chrome.storage.local.get("server");
  const saved = server ? server.replace(/\/+$/, "") : null;
  return [...new Set([saved, ...PORTS].filter(Boolean))];
}

async function post(base, prompt) {
  let res;
  try {
    res = await fetch(`${base}/api/scan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt }),
      signal: AbortSignal.timeout(45_000),
    });
  } catch (e) {
    return { ok: false, retry: true, error: e && e.name === "TimeoutError" ? "Nutcracker took too long to answer" : "Nutcracker isn't running on this computer" };
  }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (res.ok && data) return { ok: true, scan: data, server: base };
  if (res.status === 403) return { ok: false, retry: true, error: "The Nutcracker server doesn't accept this extension yet", hint: `Start it with NC_ALLOWED_ORIGINS=chrome-extension://${chrome.runtime.id}` };
  return { ok: false, retry: false, error: data && typeof data.error === "string" ? data.error : `The Nutcracker server answered HTTP ${res.status}` };
}

/** Scan through the first server that answers. A real refusal (vault down, write budget) is final: no retry. */
async function scan(prompt) {
  let last = { ok: false, error: "Nutcracker isn't running on this computer" };
  for (const base of await candidates()) {
    last = await post(base, prompt);
    if (last.ok || !last.retry) return last;
  }
  return last;
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg && msg.type === "scan" && typeof msg.prompt === "string") {
    scan(msg.prompt).then(reply);
    return true; // async reply
  }
  return false;
});
