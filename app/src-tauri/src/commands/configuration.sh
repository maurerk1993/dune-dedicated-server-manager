# One on-demand projection. Paths and filters are internal, never supplied by the UI.
set -eu
export LC_ALL=C
ns=__NAMESPACE__
kube() {
    timeout 4 sudo -n /usr/local/bin/kubectl get "$@" --request-timeout=3s
}
claims=$(kube pvc -n "$ns" -o 'custom-columns=NAME:.metadata.name,VOLUME:.spec.volumeName,STATE:.status.phase' --no-headers)
pv=$(printf '%s\n' "$claims" | awk '
    $1 ~ /-pvc$/ && $1 !~ /-db-pvc$/ { n++; if ($3 == "Bound") name=$2 }
    END { if(n!=1 || name !~ /^[a-z0-9][a-z0-9.-]*$/) exit 1; print name }')
base=$(kube pv "$pv" -o jsonpath='{.spec.local.path}{.spec.hostPath.path}')
case "$base" in /*) ;; *) exit 1;; esac
# Refuse symlinks, non-regular or oversized inputs; reject a file that changed mid-read.
sudo -n timeout 6 sh -s -- "$base" <<'CONFIG_READ'
set -eu
export LC_ALL=C
base=$(realpath "$1")
[ "$base" != / ]
saved="$base/Saved"
if [ ! -d "$saved" ] && [ -d "$base/UserSettings" ]; then saved="$base"; fi
[ -d "$saved" ] && [ "$(realpath "$saved")" = "$saved" ] || exit 1
read_one() {
    id=$1
    file=$2
    if [ ! -e "$file" ]; then
        printf 'F %s -\n' "$id"
        return
    fi
    [ -f "$file" ] && [ "$(realpath "$file")" = "$file" ] || exit 1
    meta=$(stat -c '%s %Y %i' "$file")
    set -- $meta
    [ "$1" -le 131072 ] || exit 1
    printf 'F %s %s\n' "$id" "$2"
    awk -v keys='__KEYS__' -v src="$id" '
      function trim(s){sub(/^[ \t]+/,"",s);sub(/[ \t\r]+$/,"",s);return s}
      BEGIN {
        n=split(keys,names," ")
        for(i=1;i<=n;i++) {
          split(names[i],a,":")
          key=tolower(a[1]); label[key]=a[1]; kind[key]=a[2]; options[key]=a[3]
        }
      }
      {
        line=$0
        if(NR==1)sub(/^\357\273\277/,"",line)
        sub(/[;#].*$/,"",line)
        line=trim(line)
        if(line ~ /^\[/){section=tolower(line);next}
        pos=index(line,"=")
        if(!pos)next
        k=tolower(trim(substr(line,1,pos-1)))
        if(!(k in label))next
        if(++count>192)exit 1
        v=tolower(trim(substr(line,pos+1)))
        if(kind[k]=="v") ok=(src=="engine" && section=="[consolevariables]")
        else ok=((src=="custom" || src=="generated" || src=="template") && section=="[/script/dunesandbox.userservercustomsettings]")
        if(length(v)>40 || !(v ~ /^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)(e[+-]?[0-9]+)?$/ ||
           v=="false" || v=="true" || (v ~ /^[a-z]+$/ && index("," options[k] ",","," v ","))))v="?"
        print "V",label[k],ok+0,v
      }' "$file"
    [ "$meta" = "$(stat -c '%s %Y %i' "$file")" ] || exit 1
}
read_one engine "$saved/UserSettings/UserEngine.ini"
read_one game "$saved/UserSettings/UserGame.ini"
read_one custom "$saved/UserSettings/UserServerCustomSettings.ini"
read_one generated "$saved/Config/LinuxServer/ServerCustomSettings.ini"
read_one template /home/dune/.dune/download/scripts/setup/config/UserServerCustomSettings.ini
printf 'END\n'
CONFIG_READ
