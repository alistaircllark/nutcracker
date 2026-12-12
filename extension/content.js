// Nutcracker for Grok: holds a message at the moment you send it, has the local Nutcracker server seal its secrets
// (rules first, then the Grok sweeper), swaps each one for its ref in the prompt box, and only then lets it go.
// Fail closed: if the server can't be reached or a sealed value is still in the box, the message is not sent.
(() => {
  // Never guard Nutcracker's own site (or any local dev page): it seals through the server itself, and a second
  // seal from here would hand it refs from a different scan. The manifest excludes these hosts too.
  if (location.hostname === "127.0.0.1" || location.hostname === "localhost") return;
  const { pair, rewrite, leftovers } = globalThis.NutcrackerRedact;
  const SEND_BEAT_MS = 1400; // how long the rewritten prompt stays on screen before it is sent

  let busy = false; // a scan is in flight: swallow further sends
  let letThrough = false; // our own re-send, already checked
  let sessionSealed = 0;
  // On grok.com the composer is known: Enter or the send button seals, then sends. On any other site the box you're
  // typing in is guarded: Enter in a chat-style box (contenteditable or a one-line input) seals, then sends;
  // Alt+Shift+S seals the focused box (any textarea too) without sending.
  const ON_GROK = location.hostname === "grok.com";
  const EDITABLE = 'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]';
  const passOnce = new WeakMap(); // editor -> text already sealed and checked: the next Enter with this exact text goes
  const isField = (n) => n instanceof HTMLTextAreaElement || n instanceof HTMLInputElement;

  // ---------- finding Grok's composer ----------
  const editorOf = (node) => {
    if (!(node instanceof Element)) return null;
    if (ON_GROK) return node.closest('form [contenteditable="true"], form textarea');
    const hit = node.closest(EDITABLE);
    if (!hit || isField(hit)) return hit;
    let root = hit; // the outermost editable element is the box
    while (root.parentElement && root.parentElement.isContentEditable) root = root.parentElement;
    return root;
  };
  const sendButton = (editor) => {
    const form = editor.closest("form");
    return form ? form.querySelector('button[data-composer-action="send"], button[type="submit"]') : null;
  };
  const readText = (editor) => (isField(editor) ? editor.value : editor.innerText).replace(/\u00a0/g, " ");

  // ---------- rewriting the prompt box ----------
  /** Replace the first occurrence of `value` inside one text node, through the editor's own input path. */
  function replaceInPlace(editor, value, ref) {
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const at = node.data.replace(/\u00a0/g, " ").indexOf(value);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + value.length);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      return document.execCommand("insertText", false, ref);
    }
    return false;
  }

  function replaceAll(editor, text) {
    editor.focus();
    if (isField(editor)) {
      const proto = editor instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(editor, text);
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    document.execCommand("selectAll");
    document.execCommand("insertText", false, text);
  }

  function applyRefs(editor, text, pairs) {
    editor.focus();
    if (isField(editor)) {
      replaceAll(editor, rewrite(text, pairs));
    } else {
      let allInPlace = true;
      for (const p of pairs) if (!replaceInPlace(editor, p.value, p.ref)) allInPlace = false;
      if (!allInPlace) replaceAll(editor, rewrite(text, pairs)); // a value split across formatting: rewrite the whole box
    }
    const now = readText(editor);
    return leftovers(now, pairs).length === 0 && pairs.every((p) => now.includes(p.ref));
  }

  function caretToEnd(editor) {
    if (isField(editor)) return;
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function resend(editor) {
    if (!ON_GROK) return resendAnywhere(editor);
    letThrough = true;
    try {
      const btn = sendButton(editor);
      if (btn && !btn.disabled) btn.click();
      else editor.closest("form")?.requestSubmit();
    } finally {
      setTimeout(() => { letThrough = false; }, 0);
    }
  }

  /** Any other site: replay the Enter the user pressed. If the page ignores a replayed key, the box keeps the
   *  sealed text and the user's next Enter (same text) goes straight through. */
  function resendAnywhere(editor) {
    const text = readText(editor);
    passOnce.set(editor, text);
    letThrough = true;
    try {
      editor.focus();
      const init = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
      editor.dispatchEvent(new KeyboardEvent("keydown", init));
      editor.dispatchEvent(new KeyboardEvent("keypress", init));
      editor.dispatchEvent(new KeyboardEvent("keyup", init));
    } finally {
      setTimeout(() => { letThrough = false; }, 0);
    }
  }

  // ---------- the check ----------
  async function guard(editor, send = true) {
    const text = readText(editor);
    if (!text.trim()) return;
    busy = true;
    panel.show({ state: "checking" });
    let res;
    try {
      res = await chrome.runtime.sendMessage({ type: "scan", prompt: text });
    } catch {
      res = { ok: false, error: "The extension was reloaded. Refresh this page." };
    }
    try {
      if (!res || !res.ok) return panel.show({ state: "blocked", reason: (res && res.error) || "No answer from Nutcracker", hint: res && res.hint });
      const scan = res.scan;
      const pairs = pair(text, scan);
      if (!pairs) return panel.show({ state: "blocked", reason: "The scan result didn't line up with your message", scan });
      if (readText(editor) !== text) return panel.show({ state: "blocked", reason: "The message changed while it was being checked. Send it again", scan });
      if (pairs.length === 0) {
        panel.show({ state: "clean", scan });
        return send ? resend(editor) : passOnce.set(editor, text);
      }
      if (!applyRefs(editor, text, pairs)) return panel.show({ state: "blocked", reason: "A sealed value was still in the box after the rewrite", scan });
      caretToEnd(editor);
      sessionSealed += pairs.length;
      panel.show({ state: "sealed", scan, pairs, total: sessionSealed });
      await new Promise((r) => setTimeout(r, SEND_BEAT_MS));
      // Last look before it leaves: nothing sealed may have come back into the box.
      if (leftovers(readText(editor), pairs).length) return panel.show({ state: "blocked", reason: "A sealed value came back into the box", scan });
      if (send) resend(editor);
      else passOnce.set(editor, readText(editor));
    } finally {
      busy = false;
    }
  }

  function intercept(e, editor) {
    if (letThrough || !editor) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!busy) guard(editor);
  }

  window.addEventListener("keydown", (e) => {
    if (!ON_GROK && e.altKey && e.shiftKey && e.code === "KeyS") { // seal the focused box, don't send
      const editor = editorOf(document.activeElement);
      if (!editor || !readText(editor).trim()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!busy) guard(editor, false);
      return;
    }
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    const editor = editorOf(e.target);
    if (!editor || !readText(editor).trim()) return;
    if (!ON_GROK) {
      if (editor instanceof HTMLTextAreaElement) return; // Enter in a plain textarea is a new line: use Alt+Shift+S
      if (passOnce.get(editor) === readText(editor)) { passOnce.delete(editor); return; } // already sealed and checked
    }
    intercept(e, editor);
  }, true);

  window.addEventListener("click", (e) => {
    if (!ON_GROK) return;
    const btn = e.target instanceof Element ? e.target.closest('button[data-composer-action="send"], form button[type="submit"]') : null;
    if (!btn) return;
    const form = btn.closest("form");
    const editor = form && form.querySelector('[contenteditable="true"], textarea');
    if (editor && readText(editor).trim()) intercept(e, editor);
  }, true);

  window.addEventListener("submit", (e) => {
    if (!ON_GROK) return;
    const editor = e.target instanceof Element ? e.target.querySelector('[contenteditable="true"], textarea') : null;
    if (editor && readText(editor).trim()) intercept(e, editor);
  }, true);

  // ---------- the panel ----------
  // Small by default: a round badge at the top-right corner of the prompt box. It opens for a result, then folds
  // back to the badge on its own. A blocked message stays open until it's clicked.
  const panel = (() => {
    const FOLD_AFTER_MS = 7000;
    const host = document.createElement("div");
    host.id = "nutcracker-panel";
    host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483646;";
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      * { box-sizing: border-box; margin: 0; }
      .wrap { display: flex; flex-direction: column; align-items: flex-end; gap: 6px;
        font: 13px/1.4 "Avenir Next", "Helvetica Neue", system-ui, sans-serif; color: #fff; }
      .badge { display: flex; align-items: center; gap: 7px; height: 30px; padding: 0 10px 0 4px; border: 1px solid #fff;
        border-radius: 15px; background: #0b0b0b; color: #fff; cursor: pointer; font: inherit; font-size: 12px; font-weight: 600; }
      .badge:hover { border-color: #d2202f; }
      .badge:focus-visible { outline: 2px solid #d2202f; outline-offset: 2px; }
      .badge img { width: 22px; height: 22px; border-radius: 50%; image-rendering: pixelated; }
      .dot { width: 6px; height: 6px; border-radius: 50%; background: #fff; }
      .wrap[data-state="checking"] .dot { animation: pulse .9s ease-in-out infinite; }
      .wrap[data-state="blocked"] .dot { background: #d2202f; }
      .wrap[data-state="blocked"] .badge { border-color: #d2202f; }
      @keyframes pulse { 50% { opacity: .2; } }
      .card { width: 288px; background: #0b0b0b; border: 1px solid #fff; border-radius: 6px; overflow: hidden;
        box-shadow: 0 10px 30px rgba(0,0,0,.5); transform-origin: bottom right; animation: open .18s cubic-bezier(.2,.8,.2,1); }
      @keyframes open { from { opacity: 0; transform: translateY(4px) scale(.98); } }
      .wrap.folded .card { display: none; }
      .in { padding: 10px 12px 10px; }
      h2 { font: 700 14px/1.3 "Avenir Next", "Helvetica Neue", system-ui, sans-serif; color: #fff; }
      .wrap[data-state="blocked"] h2 { color: #ff6b72; }
      .sub { color: #bdbdbd; font-size: 12px; margin-top: 1px; }
      .hint { margin-top: 6px; font: 10.5px/1.35 ui-monospace, "SF Mono", Menlo, monospace; color: #bdbdbd; word-break: break-all; user-select: all; }
      ul { list-style: none; padding: 0; margin: 8px 0 0; }
      li { display: flex; align-items: baseline; gap: 6px; padding: 4px 0; border-top: 1px solid #2b2b2b;
        opacity: 0; animation: rise .28s cubic-bezier(.2,.8,.2,1) forwards; }
      @keyframes rise { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
      .label { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
      .by { flex: none; font-size: 10.5px; padding: 0 5px; border-radius: 3px; border: 1px solid #fff; color: #fff; background: transparent; }
      .by.grok { background: #d2202f; border-color: #d2202f; color: #fff; font-weight: 600; }
      .ref { margin-left: auto; flex: none; font: 11px/1.3 ui-monospace, "SF Mono", Menlo, monospace; color: #fff; }
      .foot { margin-top: 7px; padding-top: 6px; border-top: 1px solid #2b2b2b; font-size: 11px; color: #bdbdbd; }
      .foot .standin { color: #ff6b72; }
      .warn { margin-top: 6px; color: #ff6b72; font-size: 11.5px; }
      @media (prefers-reduced-motion: reduce) { .card, li { animation: none; opacity: 1; } .wrap[data-state="checking"] .dot { animation: none; } }
    `;
    const wrap = el("div", "wrap folded");
    wrap.dataset.state = "idle";
    const shell = el("section", "card");
    shell.setAttribute("role", "status");
    shell.setAttribute("aria-live", "polite");
    const card = el("div", "in"); // what show() fills
    shell.append(globalThis.NutcrackerKnit(288, "full"), card, globalThis.NutcrackerKnit(288, "trim"));
    const badge = el("button", "badge");
    badge.type = "button";
    badge.setAttribute("aria-label", "Nutcracker: show or hide the last check");
    const icon = document.createElement("img");
    icon.alt = "";
    try { icon.src = chrome.runtime.getURL("icons/icon48.png"); } catch { /* no icon outside the extension */ }
    const dot = el("span", "dot");
    const status = el("span", "", "Nutcracker on");
    badge.append(icon, dot, status);
    wrap.append(shell, badge);
    root.append(style, wrap);

    let foldTimer = 0;
    let hasResult = false;
    badge.addEventListener("click", () => {
      clearTimeout(foldTimer);
      if (hasResult) wrap.classList.toggle("folded");
    });

    function el(tag, cls, text) {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text != null) n.textContent = text;
      return n;
    }

    /** Sit just above the prompt box's top-right corner, so the box and its send button stay clear. */
    function place() {
      const editor = document.querySelector('form .ProseMirror[contenteditable="true"], form [contenteditable="true"], form textarea');
      const form = editor && editor.closest("form");
      const r = form && form.getBoundingClientRect();
      if (r && r.width > 0 && r.top > 120) {
        host.style.right = `${Math.max(8, Math.round(innerWidth - r.right))}px`;
        host.style.bottom = `${Math.max(8, Math.round(innerHeight - r.top + 8))}px`;
      } else {
        host.style.right = "16px";
        host.style.bottom = "16px";
      }
    }
    addEventListener("resize", place);
    setInterval(place, 1500); // the chat page re-lays itself out as messages arrive

    function providers(scan) {
      const foot = el("div", "foot");
      const vault = scan.providers && scan.providers.vault;
      const sweeper = scan.sweeper && scan.sweeper.provider;
      foot.append(
        el("span", vault === "1password" ? "" : "standin", vault === "1password" ? "1Password vault" : "Stand-in vault, not 1Password"),
        document.createTextNode("  ·  "),
        el("span", sweeper === "grok" ? "" : "standin", sweeper === "grok" ? "Grok sweeper" : "stand-in sweeper, not Grok"),
      );
      return foot;
    }

    function show(v) {
      if (!host.isConnected) document.documentElement.append(host);
      place();
      clearTimeout(foldTimer);
      hasResult = true;
      wrap.dataset.state = v.state;
      wrap.classList.remove("folded");
      card.replaceChildren();
      const live1p = !!(v.scan && v.scan.providers && v.scan.providers.vault === "1password");
      const sweeperFailed = !!(v.scan && v.scan.sweeper && v.scan.sweeper.status === "failed");
      const liveGrok = !!(v.scan && v.scan.sweeper && v.scan.sweeper.provider === "grok");
      const foldSoon = () => { foldTimer = setTimeout(() => wrap.classList.add("folded"), FOLD_AFTER_MS); };

      if (v.state === "checking") {
        status.textContent = "Checking";
        card.append(el("h2", "", "Holding your message"), el("p", "sub", "Checking for secrets before it leaves."));
        return;
      }
      if (v.state === "blocked") {
        status.textContent = "Not sent";
        card.append(el("h2", "", "Message not sent"), el("p", "sub", v.reason + "."));
        if (v.hint) card.append(el("p", "hint", v.hint));
        return;
      }
      if (v.state === "clean") {
        status.textContent = "Nothing to seal";
        card.append(el("h2", "", "Nothing to seal"), el("p", "sub", "Sent as you typed it."));
        if (sweeperFailed) card.append(el("p", "warn", "The sweeper didn't answer. Only the rules checked this."));
        card.append(providers(v.scan));
        return foldSoon();
      }
      // sealed
      const n = v.pairs.length;
      status.textContent = `${v.total} sealed`;
      card.append(
        el("h2", "", `${n} secret${n === 1 ? "" : "s"} sealed in ${live1p ? "1Password" : "the stand-in vault"}`),
        el("p", "sub", `Grok gets ${n === 1 ? "a reference" : "references"}, never the value${n === 1 ? "" : "s"}.`),
      );
      const list = el("ul");
      v.pairs.forEach((p, i) => {
        const li = el("li");
        li.style.animationDelay = `${i * 90}ms`;
        // "Grok" only when the live Grok sweeper ran; the stand-in sweeper is named as what it is.
        const byText = p.by === "rule" ? "rule" : liveGrok ? "Grok" : "stand-in";
        li.append(el("span", "label", p.label), el("span", p.by === "rule" ? "by" : "by grok", byText), el("code", "ref", p.ref.replace(/^\[\[secret:|\]\]$/g, "")));
        list.append(li);
      });
      card.append(list);
      if (sweeperFailed) card.append(el("p", "warn", "The sweeper didn't answer. Only the rules checked this."));
      card.append(providers(v.scan));
      foldSoon();
    }

    document.documentElement.append(host);
    place();
    return { show };
  })();
})();
