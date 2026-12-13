# Manual only. No database client, container exec, file content or raw logs in the result.
set -u
export LC_ALL=C
ns=__NAMESPACE__
k() { timeout 4 sudo -n /usr/local/bin/kubectl get "$@" --request-timeout=3s; }
kn() { k -n "$ns" "$@" -o json; }
cri() { timeout 4 sudo -n /usr/local/bin/crictl --runtime-endpoint unix:///run/k3s/containerd/containerd.sock --timeout 3s "$@"; }

# Each missing section remains unknown. Never convert a failed request to zero.
k nodes -o json | jq -c 'select(.items|length==1) | .items[0].status.conditions[]
  | select(.type=="DiskPressure" and (.status=="True" or .status=="False"))
  | {kind:"pressure", active:(.status=="True")}'
kn database | jq -c 'select(.items|length==1) | .items[0].status.phase | select(type=="string")
  | {kind:"database",ready:(.=="Ready")}'
kn battlegroupdirectorstats | jq -c '
  def count($k): map(.[$k]) | if all(.[];type=="number" and .>=0) then add else null end;
  select(.items|length==1) | [.items[0].status.serverStates[] | .players.online] | select(length>0)
  | {kind:"players",online:count("actual"),queued:count("inQueue"),traveling:count("inTransit"),grace:count("inGracePeriod")}'

# Join completed dump pods to operator resource UIDs on the host only.
pods=$(kn pods | jq -c '
 [.items[] | select(any(.spec.containers[]; .name=="database")) |
  {owner:.metadata.ownerReferences[0].kind,uid:.metadata.ownerReferences[0].uid,
   ready:(.metadata.deletionTimestamp==null and any(.status.conditions[]?; .type=="Ready" and .status=="True")),
   term:([.status.containerStatuses[]? | select(.name=="database") | .state.terminated][0])}]')
printf '%s' "$pods" | jq -c 'map(select(.owner=="StatefulSet")) |
 {kind:"replicas",total:length, ready:(map(select(.ready))|length)}'
ops=$(kn databaseoperations | jq -c '
 [.items[] | {uid:.metadata.uid,at:(.metadata.creationTimestamp|fromdateiso8601),
  dump:(.spec.action=="dump"),file:.spec.backup,ok:(.status.phase=="Succeeded"),
  failed:(.status.phase=="Failed")}] | sort_by(.at)')
printf '%s' "$ops" | jq -c '
 map(select(.ok==false and .failed==false)) as $pending |
 {kind:"operations", pending:($pending|length),oldest:($pending[0].at),
 dumping:($pending|map(select(.dump))|length),failed:(map(select(.failed))|length),
 last_failed:(map(select(.dump and (.ok or .failed)))|last|.failed)}'
last=$(printf '%s' "$ops" | jq -c 'map(select(.dump and .ok))|last|select(.uid!=null)')
if [ -n "$last" ]; then
    printf '%s' "$pods" | jq -c --argjson last "$last" '
      [.[]|select(.owner=="DatabaseOperation" and .uid==$last.uid and .term.exitCode==0)
      | .term | {kind:"backup", start:(.startedAt|fromdateiso8601),end:(.finishedAt|fromdateiso8601)}]
      | max_by(.end) | select(.!=null)'
fi

# Inspect only the exact regular file named by a successful dump. Never list the dump directory.
pv=$(kn pvc | jq -er '[.items[] | select(.metadata.name | endswith("-pvc") and (endswith("-db-pvc")|not))]
  | select(length==1 and .[0].status.phase=="Bound") | .[0].spec.volumeName | select(test("^[a-z0-9][a-z0-9.-]+$"))')
if [ -n "$pv" ]; then
    base=$(k pv "$pv" -o json | jq -er '.spec.local.path // .spec.hostPath.path | select(startswith("/"))')
    file=$(printf '%s' "$last" | jq -er '.file | select(type=="string" and test("^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,190}$"))')
    if [ -n "$base" ]; then
        timeout 3 sudo -n sh -s -- "$base" "$file" <<'VOLUME'
set -eu
base=$1
[ "$base" != / ] && [ -d "$base" ] && [ "$(realpath "$base")" = "$base" ] || exit 1
df -Pk "$base" | awk 'NR==2 && $2>0 { printf "{\"kind\":\"disk\",\"total\":%s,\"used\":%s,\"available\":%s}\n",$2,$3,$4 }'
[ -n "$2" ] || exit 0
f="$base/Saved/DatabaseDumps/$2"
if [ ! -d "$base/Saved" ]; then f="$base/DatabaseDumps/$2"; fi
[ -f "$f" ] && [ "$(realpath "$f")" = "$f" ] || exit 0
stat -c '{"kind":"archive","bytes":%s,"modified":%Y}' "$f"
VOLUME
    fi
fi

running=$(uname -r)
alpine=$(head -c 40 /etc/alpine-release)
installed=$(awk '/^P:linux-virt$/{getline;sub(/^V:/,"");sub(/-r/,"-");print $0 "-virt";exit}' /lib/apk/db/installed)
jq -cn --arg running "$running" --arg alpine "$alpine" --arg installed "$installed" \
 '{kind:"kernel",$running,$alpine,$installed}'
