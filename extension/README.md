# Nutcracker for Grok (Chrome extension)

Type a message into grok.com. When you send it, the extension holds it, asks the local Nutcracker server to seal any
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

## What it shows

The badge opens into a small card for each send, then folds away. The card lists each sealed secret by label and ref (never the value), and who caught it: a rule or the sweeper.
It always names the providers the server reports, so a stand-in vault or stand-in sweeper is never shown as
1Password or Grok.

## Limits

- Text only. Images and file attachments are not checked.
- grok.com only.
- Inside Grok's chat a ref is a dead end: nothing there can resolve it. Resolving a ref for an allowed tool, and
  denying it for the others, happens in Nutcracker's own agent.

## Files

- `redact.js`: pairs the scan's findings with their refs and rewrites the text. Tested in `redact.test.ts`.
- `content.js`: catches Enter and the send button on grok.com, rewrites the prompt box, draws the panel.
- `background.js`: the only part that calls the server.
- `knit.js`: the ugly-sweater bands on the card and popup (white and red on black), drawn as SVG.
- `popup.html`, `popup.js`: the server address.
- `icons/`: the nutcracker icon (pixel art, drawn for this project).
