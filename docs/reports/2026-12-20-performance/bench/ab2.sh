#!/bin/bash
# ab2.sh <label>: reload the bench window, let it settle, grab services, open sidebar, run the 12-chat bench twice (keep both)
cd /Users/leularia/Desktop/VOLT/volt/.git/volt-ticket-rig
node reload.mjs 9971 >/dev/null; sleep 60
(node cdp.mjs 9971 eval "$(cat grab.js)" & sleep 1; node keys.mjs 9971 F1 Escape; wait) >/dev/null
for i in 1 2; do node switchBench.mjs 9971 --chats 12 --rounds 3 --out /tmp/vtk/ab2-$1-$i.json | sed "s/^/$1#$i /"; done
