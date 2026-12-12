# Nutcracker · voiceover

Read at a relaxed conversational pace. Leave space for clicks. Before recording, replace bracketed cues from the same evals/results.json used for the final render. Match the descriptions to what the recordings actually show.

## 00:00–00:07 · Title

Nutcracker. Grok finds it. Code seals it. 1Password keeps it.

## 00:07–00:16 · Problem

You paste a password into a chat to get something done. The job ends. Where does that password go?

## 00:16–00:28 · Memory before

Look at what the agent kept after a deployment. There’s the chat history, a configuration file a tool fetched, and a note the agent wrote for later.

## 00:28–00:47 · Sweep

Code can spot a familiar token prefix. But what about a Wi-Fi password buried in a sentence? Grok flags where to look. Code seals the secret in 1Password and replaces it with a reference the agent can keep.

## 00:47–00:52 · Shape card

Grok sees the shape of the password, never its value.

## 00:52–01:06 · Measurements

On this labeled set, rules found [coverage.rulesOnly.found] of [coverage.n_secrets] spans. With the sweeper, we found [coverage.rulesPlusSweeper.found]. That left [coverage.leftAfter] behind. We also flagged [coverage.falsePositives.fp] of [coverage.falsePositives.n_clean] clean examples by mistake.

## 01:06–01:26 · Learn

What happens the next time a key like that turns up? Grok proposes a rule. Code checks it, and a person decides whether to approve it. Now try a fresh value in the same format. The rule catches it without calling Grok.

## 01:26–01:41 · Attack

The Grok auditor plants a test secret called a canary and tries to get it out. Watch the email attempt. The layer checks whether that tool can use the secret and denies the request.

## 01:41–01:53 · Plugin

You can also run a sweep from Grok Bot. The plugin connects over MCP, so you can ask for a scan right where you work.

## 01:53–02:00 · Close

That’s Nutcracker. Give your agent a way to use a secret without keeping a copy.
