#!/bin/bash
cd /Users/leularia/Desktop/VOLT/volt/.git/volt-ticket-rig
node reload.mjs 9971 >/dev/null; sleep 45
(node cdp.mjs 9971 eval "$(cat grab.js)" & sleep 1; node keys.mjs 9971 F1 Escape; wait) >/dev/null
node switchBench.mjs 9971 --chats 2 --rounds 0 >/dev/null
node countSwitch.mjs 9971 8 3 | sed "s/^/$1 /"
