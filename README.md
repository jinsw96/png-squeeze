# png-squeeze

Losslessly rewrites 1280x720 screenshots as the smallest PNG it can find, for make.fun's
[screenshot squeeze bounty](https://make.fun/bounty/png-squeeze-01-run-20261127).

[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/jinsw96/png-squeeze/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)

## How it works

1. `png.mjs` decodes the stored PNG into RGBA pixels.
2. The smallest colour type that holds the image exactly is chosen: grey (type 0), grey+alpha (4),
   RGB (2), palette (3) when 256 colours or fewer, otherwise RGBA (6).
3. Each candidate is filtered every way (none, sub, up, average, paeth, and a per-row minimum-sum
   choice), deflated twice at level 9 with the default and filtered strategies, and the smallest
   output wins.

Run it on a set:

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Licence

MIT.
