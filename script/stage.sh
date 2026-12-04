#!/usr/bin/env bash
# Stages the live pool for the demo video. Every step is a real transaction on Unichain Sepolia; this only sets them up
# ahead of the camera so the video doesn't sit through 5-minute scoring periods.
#
#   script/stage.sh seat      THE DEMO: losing periods until the curator is one strike from losing the seat, then one more
#                             losing period left unscored. On camera: "Score this period" opens the seat, then
#                             "Take over as curator" hands it to a new wallet. About 20-30 minutes.
#   script/stage.sh demote    a curator above probation drops a step on camera (climbs first if needed).
#   script/stage.sh climb     small two-way trades until stopped (Ctrl+C); the curator climbs.
#   script/stage.sh status    the curator's standing
#
# Trades come from the trader account in .env.demo (FOLLOWER_KEY), never the curator.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env.demo; set +a
RPC=${RPC:-https://sepolia.unichain.org}
HOOK=$(python3 -c "import json;print(json.load(open('deployments/1301.json'))['hook'])")
POOL=$(python3 -c "import json;print(json.load(open('deployments/1301.json'))['poolId'])")
NAMES=(Probation Established "Creator's limits")

standing() { cast call "$HOOK" 'standing(bytes32)(uint8,uint16,uint40,bool,int128,uint128,uint16)' "$POOL" --rpc-url "$RPC" | awk '{print $1}'; }
seat_after() { cast call "$HOOK" 'mandate(bytes32)((address,int8,uint32,uint32,uint16,int32,uint128,(uint24,uint24,uint32),(uint24,uint24,uint32),uint16))' "$POOL" --rpc-url "$RPC" | grep -o '[0-9]*)$' | tr -d ')'; }
field() { standing | sed -n "${1}p"; }
status() {
  read -r tier streak start _ markout volume strikes <<<"$(standing | tr '\n' ' ')"
  now=$(cast block latest -f timestamp --rpc-url "$RPC")
  printf '%s  %s, streak %s, strikes %s, period %ss old, LPs %s USDC on %s USDC traded\n' "$(date +%H:%M:%S)" "${NAMES[$tier]}" "$streak" \
    "$strikes" "$((now - start))" "$(python3 -c "print(round($markout/1e6, 4))")" "$(python3 -c "print(round($volume/1e6, 2))")"
}
step() { STEP=$1 forge script script/LiveDemo.s.sol --tc LiveDemo --rpc-url "$RPC" --broadcast --private-key "0x${FOLLOWER_KEY#0x}" >/dev/null 2>&1 || echo "  ($1 failed; retrying next round)"; }
wait_epoch_end() {
  local s; s=$(field 3)
  while [ $(( $(cast block latest -f timestamp --rpc-url "$RPC") - s )) -lt 305 ]; do sleep 10; done
}
# One losing period: a trader pushes the price off Chainlink (LPs gain; that period is scored), then an arbitrageur pulls
# it back in the next period (LPs lose). With score=yes the losing period is scored too; otherwise it is left for camera.
loss() {
  echo "  - a trader pushes the pool 10% above Chainlink (LPs gain)"; step push
  sleep 70; TRADES=2 step trade; sleep 70; TRADES=2 step trade
  wait_epoch_end; TRADES=2 step trade; status
  echo "  - an arbitrageur takes it back to Chainlink (LPs lose)"; step arb
  sleep 70; TRADES=2 step trade; sleep 70; TRADES=2 step trade
  wait_epoch_end
  if [ "$1" = "score" ]; then TRADES=2 step trade; fi
  status
}

case "${1:-status}" in
  seat)
    need=$(seat_after)
    [ "${need:-0}" -gt 0 ] || { echo "This pool's seat never opens (seatAfter = 0)."; exit 1; }
    echo "The seat opens at $need strikes. Starting:"; step trade; status
    wait_epoch_end; TRADES=2 step trade; status
    while [ "$(field 1)" != "0" ] || [ "$(field 7)" -lt $((need - 1)) ]; do
      echo "Losing period (scored):"; loss score
    done
    echo "Final losing period, left unscored for the camera:"; loss leave
    echo "Ready: the pool shows 'LPs lost money. Scoring it opens the curator's seat to anyone.'"
    echo "On camera: Score this period, then Take over as curator (from any wallet but the curator's)." ;;
  demote)
    echo "1/4 a fresh period, and a curator above probation (an idle pool will have dropped them: climb back first)"
    step trade; status
    while [ "$(field 1)" = "0" ]; do sleep 100; step trade; status; done
    wait_epoch_end; TRADES=2 step trade; status
    echo "2-3/4 a losing period"; loss leave
    echo "Ready: click 'Score this period' on camera; the curator drops a step." ;;
  climb)
    while true; do step trade; status; sleep 100; done ;;
  status) status ;;
  *) echo "usage: script/stage.sh seat | demote | climb | status"; exit 1 ;;
esac
