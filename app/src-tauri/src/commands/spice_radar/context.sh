# Read only. This preamble runs before each step so that a stopped world,
# ambiguous instance, or replaced game container cannot reuse another's result.
set -eu
set -f
ns=$1
bg=$2
k() { sudo -n /usr/local/bin/kubectl --request-timeout=5s -n "$ns" "$@"; }
# A database pod belongs to the namespace. Do not guess in multi-group installs.
[ "$(k get battlegroups -o 'jsonpath={range .items[*]}{.metadata.name}{"|"}{.status.phase}{"\n"}{end}')" = "$bg|Healthy" ] || exit 21
servers=$(k get battlegroup "$bg" -o 'jsonpath={range .status.servers[*]}{.partitionMap}{"|"}{.partitionIndex}{"|"}{.dimensionIndex}{"|"}{.ready}{"\n"}{end}')
area=$(printf '%s\n' "$servers" | awk -F'|' '$1=="DeepDesert_1" && $4=="true" {n++; p=$2; d=$3} END {if(n==1 && p~/^[0-9]+$/ && d~/^[0-9]+$/) print p, d}')
set -- $area
[ "$#" = 2 ] || exit 21
part=$1
dim=$2
# Return only the selected server's identity and build. Nothing from player data.
rows=$(k get pods -l role=igw-server --field-selector=status.phase=Running -o 'jsonpath={range .items[*]}{.metadata.labels.serverset}{"|"}{.metadata.name}{"|"}{.metadata.deletionTimestamp}{"|"}{.status.containerStatuses[?(@.name=="server")].ready}{"|"}{.status.containerStatuses[?(@.name=="server")].containerID}{"|"}{.spec.containers[?(@.name=="server")].image}{"|"}{.status.containerStatuses[?(@.name=="server")].state.running.startedAt}{"\n"}{end}')
game=$(printf '%s\n' "$rows" | awk -F'|' '
  $1 ~ /-deepdesert-1$/ && $3=="" && $4=="true" {
    n++; p=$2; run=$5; image=$6; started=($7 ~ /^[0-9T:Z.-]+$/ ? $7 : "")
  }
  END {if(n!=1)exit 1; print p,run,image,started}
') || exit 21
set -- $game
[ "$#" = 3 ] || [ "$#" = 4 ] || exit 21
pod=$1
run=$2
run_started_at=${4-}
case "$3" in */seabass-server:*) build=${3##*:};; *) exit 21;; esac
case "$build" in ''|*[!a-zA-Z0-9_.-]*) exit 21;; esac
case "$run" in containerd://*|docker://*|cri-o://*) ;; *) exit 21;; esac
