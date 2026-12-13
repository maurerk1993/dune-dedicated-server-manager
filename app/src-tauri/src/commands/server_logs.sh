# Once per user request. Only a time, role, level, category and local alias leave the VM.
set -u
export LC_ALL=C
ns=__NAMESPACE__
k() { timeout 3 sudo -n /usr/local/bin/kubectl --request-timeout=2s "$@"; }
pods=$(k get pods -n "$ns" --field-selector=status.phase=Running -o json |
  jq -r '[.items[] as $p | $p.status.containerStatuses[]? | select(.ready==true)
    | select(.name=="director" or .name=="gateway" or .name=="server"
      or (.name=="database" and $p.metadata.ownerReferences[0].kind=="StatefulSet"))
    | [.name,$p.metadata.name]] | sort | .[:9][] | @tsv')

# Prefix every record independently; payloads cannot inject source boundaries.
{
  n=0
  while read -r role pod; do
    [ -n "$pod" ] || continue
    if [ "$role" = server ]; then
      n=$((n+1))
      if [ "$n" -gt 5 ]; then printf 'limited\n'; break; fi
      source="map$n"
    else
      source=$role
    fi
    lines=$(k logs -n "$ns" "$pod" -c "$role" --tail=120 --timestamps=true --limit-bytes=32768) || continue
    printf 'read %s\n' "$source"
    printf '%s\n' "$lines" | awk -v s="$source" '{print s, $0}'
  done <<PODS
$pods
PODS
  k get --raw "/api/v1/namespaces/$ns/events?limit=120" |
    jq -r 'select(.items|type=="array") | "read kubernetes",
      (if .metadata.continue then "limited" else empty end),
      (.items[] | [(.series.lastObservedTime//.lastTimestamp//.eventTime//.firstTimestamp//.metadata.creationTimestamp),
                   .type,.reason] | "kubernetes " + @tsv)'
} | awk '
$1=="read" || $1=="limited" {print; next}
$2 !~ /^[0-9]+-[0-9]+-[0-9]+T[0-9:.]+Z$/ {next}
$1=="kubernetes" {
  code="cluster"
  if ($4 ~ /^(BackOff|FailedScheduling|Unhealthy|FailedMount|Killing|Started|Pulled|Created|Scheduled|Evicted)$/) code=tolower($4)
  print $1, $2, ($3=="Warning" ? "Warning" : "Info"), code, 0
  next
}
{
  msg=tolower(substr($0,length($1)+length($2)+3))
  prefix=substr(msg,1,200)
  level="Info"
  if (prefix ~ /(^|[^a-z])(error|err|fatal|ftl|panic|critical)([^a-z]|$)/) level="Error"
  else if (prefix ~ /(^|[^a-z])(warning|warn|wrn)([^a-z]|$)/) level="Warning"
  id=0
  code="message"
  # Omit attribution and heuristics on oversized or credential-bearing messages.
  if (length(msg)<=4096 && msg !~ /password|secret|bearer|token|authorization|cookie/) {
    if (msg ~ /out of memory|oomkilled/) code="memory"
    else if (msg ~ /connection refused/) code="refused"
    else if (msg ~ /timed out|timeout expired|deadline exceeded|connectiontimeout/) code="timeout"
    else if (msg ~ /failed to (travel|transfer)|travelfailure|travel failed/) code="travel_failed"
    else if (msg ~ /login failed|failed to log in|login rejected/) code="login_failed"
    else if (msg ~ /disconnect|connection closed/) code="disconnect"
    else if (msg ~ /logout|logged out/) code="logout"
    else if (msg ~ /travel complete|transfer completed/) code="arrival"
    else if (msg ~ /travel (to|from|request)|travell?ing|travelrequest|transfer player|map transfer/) code="travel"
    else if (msg ~ /postlogin|login successful/) code="login"
    else if (msg ~ /prelogin|login request/) code="login_request"
    else if ($1=="database" && msg ~ /checkpoint complete/) code="checkpoint_end"
    else if ($1=="database" && msg ~ /checkpoint starting/) code="checkpoint"
    else if (msg ~ /server hitch|long tick|tick took/) code="delay"

    # One explicit, complete identifier only. Never correlate by name, proximity
    # or across namespaces (a character ID is not necessarily an account ID).
    if ($1!="database" && match(msg,/(^|[^a-z0-9_])(character|player|user|account)[ _-]?id[" ]*[=:] *"?/)) {
      key=substr(msg,RSTART,RLENGTH)
      gsub(/[^a-z]/,"",key)
      tail=substr(msg,RSTART+RLENGTH)
      match(tail,/^[a-f0-9-]*/)
      value=substr(tail,1,RLENGTH)
      boundary=substr(tail,RLENGTH+1,1)
      if ((boundary=="" || index("\" ,;)}]",boundary)>0) &&
          tail !~ /(character|player|user|account)[ _-]?id[" ]*[=:]/ &&
          (value ~ /^[1-9][0-9]*$/ && length(value)<=20 ||
           (length(value)==16 && value ~ /^[a-f0-9]+$/ && value ~ /[1-9a-f]/) ||
           (length(value)==36 && value ~ /^[a-f0-9]+-[a-f0-9]+-[a-f0-9]+-[a-f0-9]+-[a-f0-9]+$/ &&
            substr(value,9,1)=="-" && substr(value,14,1)=="-" && substr(value,19,1)=="-" && substr(value,24,1)=="-" && value ~ /[1-9a-f]/))) {
        key=key ":" value
        if (!(key in aliases)) aliases[key]=++players
        id=aliases[key]
      }
    }
  }
  print $1, $2, level, code, id
}
END { print "complete" }'
