# Read the startup window of this partition's current file, never a rotated log,
# archive, broad filesystem scan, Kubernetes log tail, or raw log transfer.
printf 'context %s %s %s %s\n' "$build" "$dim" "$part" "$run"
printf 'clock %s\n' "$(date -u +%s)"
k exec "$pod" -c server -- sh -c '
  f="/home/dune/server/DuneSandbox/Saved/Logs/DuneSandbox_PIDX-$1.log"
  [ -f "$f" ] && [ -r "$f" ] || exit 22
  head -c 524288 "$f" | awk "$2"
' radar "$part" '
  /^(\[[^]]*\])*[[:space:]]*LogWorldLayout: Display:/ && match($0,/\047DA_DeepDesert_1_Layout_[0-9]+\047 layout selected/) {
    v=substr($0,RSTART,RLENGTH); sub(/^.*Layout_/,"",v); sub(/\047.*/,"",v); print "layout",v
  }
  /^(\[[^]]*\])*[[:space:]]*LogCoriolis: Display: This Coriolis Cycle start date UTC: / { print "start",substr($0,index($0,"UTC: ")+5,19) }
  /^(\[[^]]*\])*[[:space:]]*LogCoriolis: Display: Next Coriolis Cycle start date UTC: / { print "end",substr($0,index($0,"UTC: ")+5,19) }
'
