#!/bin/sh
# Stand-in merchant. Reads the card from $CARD (put there by `op run` from an op:// reference), charges nothing,
# and prints only the last 4 digits. Usage: CARD='op://Nutcracker Demo/<item id>/number' op run -- ./checkout.sh <item>
item="${1:-item}"
digits=$(printf '%s' "$CARD" | tr -cd '0-9')
if [ -z "$digits" ]; then echo "checkout: no card in \$CARD (run it under op run with an op:// reference)" >&2; exit 1; fi
case "$CARD" in op://*) echo "checkout: \$CARD is still a reference; run it under op run" >&2; exit 1;; esac
echo "Order confirmed (stand-in merchant): $item, charged to card ending $(printf '%s' "$digits" | tail -c 4)"
