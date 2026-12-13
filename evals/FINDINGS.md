# Offline replay of the committed eval

Using the default seed `learning-variant-1`, I ran the learning eval’s 80% span
check with built-ins alone (7/17) and with all eight committed learned patterns
added (16/17). The only miss was `arrival-3`, kind `password`, label `Guest wifi`.

> 📶 the wifi is [8 lowercase letters followed by 2 digits], door code [4 digits].

The learned door-code pattern catches the second span. None of the learned
patterns targets wifi, and the built-in password rule needs an explicit password
keyword. A context-aware sweeper should flag this. A broad “wifi is” rule also
matches ordinary network status updates in the clean sets. The particular mix
of letters and digits is too specific to this example to justify a built-in.

On all 40 held-out clean samples, built-ins flagged no IDs. Adding the learned
patterns also flagged none. All three historical coverage false positives
therefore came from the sweeper. The committed aggregates omit their IDs, and
an offline replay cannot recover them.
