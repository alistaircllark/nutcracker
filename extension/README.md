# Nutcracker for Grok (Chrome extension)

Works in any text box. On grok.com: type a message; when you send it, the extension holds it, asks the local Nutcracker server to seal any
secrets (`POST /api/scan`: the rules, then the Grok sweeper, then the vault), swaps each secret for its ref in the
prompt box, and then sends it. Grok gets `[[secret:password_1]]`, never the value.

If the server can't be reached, or a sealed value is still in the box after the rewrite, the message is **not sent**.

## Run it

1. Start the server so it accepts this extension (the ID is fixed by the `key` in `manifest.json`):

   ```
   NC_ALLOWED_ORIGINS=chrome-extension://pnonmpmakfifmmgcjaminhnjbpgbhjka npm run dev
   ```

   For the live run, put the same variable in front of the `op run ... npm run dev:live` command.
2. Chrome → `chrome://extensions` → turn on **Developer mode** → **Load unpacked** → pick this `extension/` folder.
3. Open or refresh grok.com. A small Nutcracker badge sits at the top-right corner of the prompt box.

After changing any file here, click the reload arrow on the extension's card in `chrome://extensions`, then refresh
grok.com.

The server address defaults to `http://127.0.0.1:8787`. Click the extension's icon to change it. If that address
is down or doesn't accept the extension, `127.0.0.1:8789` is tried next.

## Any other site

The extension runs on every page, guarding the text box you're typing in:

- **Enter** in a chat-style box (contenteditable, like ChatGPT, Claude or Gemini, or a one-line input) seals the
  secrets, swaps in the refs, then replays your Enter. If a page ignores the replayed key, the sealed text stays in
  the box: press Enter again and it goes.
- **Alt+Shift+S** seals the focused box without sending. Use it for a plain textarea, where Enter is a new line.
- Password fields are left alone.

## What it shows

The badge opens into a small card for each send, then folds away. The card lists each sealed secret by label and ref (never the value), and who caught it: a rule or the sweeper.
It always names the providers the server reports, so a stand-in vault or stand-in sweeper is never shown as
1Password or Grok.

## Limits

- It does not run on `127.0.0.1` or `localhost` pages, so Nutcracker's own site is never intercepted (the site
  seals through the server itself).

- Text only. Images and file attachments are not checked.
- Outside grok.com, sending relies on replaying Enter; some pages need a second Enter.
- Inside Grok's chat a ref is a dead end: nothing there can resolve it. Resolving a ref for an allowed tool, and
  denying it for the others, happens in Nutcracker's own agent.

## Files

- `redact.js`: pairs the scan's findings with their refs and rewrites the text. Tested in `redact.test.ts`.
- `content.js`: catches Enter and the send button on grok.com, rewrites the prompt box, draws the panel.
- `background.js`: the only part that calls the server.
- `knit.js`: the ugly-sweater bands on the card and popup (white and red on black), drawn as SVG.
- `popup.html`, `popup.js`: the server address.
- `icons/`: the nutcracker icon (pixel art, drawn for this project).
