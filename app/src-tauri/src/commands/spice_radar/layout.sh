# Read only the current partition log: a bounded startup window and a bounded
# storm tail. Never scan other files or transfer game log lines back over SSH.
storm_filter=$(cat <<'RADAR_STORM_AWK'
@STORM_FILTER@
RADAR_STORM_AWK
)
printf 'context %s %s %s %s\n' "$build" "$dim" "$part" "$run"
[ -z "$run_started_at" ] || printf 'container-start %s\n' "$run_started_at"
k exec "$pod" -c server -- sh -c '
  f="/home/dune/server/DuneSandbox/Saved/Logs/DuneSandbox_PIDX-$1.log"
  [ -f "$f" ] && [ -r "$f" ] || exit 22
  head -c 524288 "$f" | awk "$3" || exit 22
  # Keep at most 512 KiB inside this shell, never in command arguments or
  # output. Separate statuses avoid relying on non-POSIX shell pipefail.
  if [ -n "$5" ] && tail_text=$(timeout -k 1 1 tail -c 524288 "$f") &&
    storm=$(printf "%s\n" "$tail_text" | LC_ALL=C awk -v part="$1" -v dim="$2" "$4"); then
    printf "storm-tail read\n"
    [ -z "$storm" ] || printf "%s\n" "$storm"
  fi
' radar "$part" "$dim" '
  /^(\[[^]]*\])*[[:space:]]*LogWorldLayout: Display:/ && match($0,/\047DA_DeepDesert_1_Layout_[0-9]+\047 layout selected/) {
    v=substr($0,RSTART,RLENGTH); sub(/^.*Layout_/,"",v); sub(/\047.*/,"",v); print "layout",v
  }
  /^(\[[^]]*\])*[[:space:]]*LogCoriolis: Display: This Coriolis Cycle start date UTC: / { print "start",substr($0,index($0,"UTC: ")+5,19) }
  /^(\[[^]]*\])*[[:space:]]*LogCoriolis: Display: Next Coriolis Cycle start date UTC: / { print "end",substr($0,index($0,"UTC: ")+5,19) }
' "$storm_filter" "$run_started_at"
printf 'clock %s\n' "$(date -u +%s)"
