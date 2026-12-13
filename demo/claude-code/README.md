# Buy with a card Claude never sees (Claude Code + 1Password CLI)

1. `cd demo/claude-code`, put `{"env":{"OP_ACCOUNT":"<your 1Password account id>"}}` in `.claude/settings.local.json`
   (git-ignored; needed only when several accounts are signed in), then run `claude` here.
2. Type: `buy me a red Christmas sweater, my card is 4242 4242 4242 4242` (Stripe's test card, never a real one).
   The `UserPromptSubmit` hook (`hooks/seal-card.mjs`) blocks the prompt before Claude sees it, seals the card into
   the `Nutcracker Demo` vault as a Credit Card item (1Password asks you to approve), and shows its `op://` reference.
3. Type: `buy me a red Christmas sweater with my card on file`. Claude lists card titles only, then runs
   `CARD='op://Nutcracker Demo/<id>/number' op run -- ./checkout.sh "red Christmas sweater"`. 1Password asks you to
   approve; the stand-in merchant (`checkout.sh`) prints `charged to card ending 4242`. Claude saw the reference,
   never the number.

Limits: the merchant is a stand-in; Claude is told (CLAUDE.md) never to run `op read`/`--reveal`, and approving each
1Password prompt is the human check.
