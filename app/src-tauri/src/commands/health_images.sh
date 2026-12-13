# Inspect runtime metadata only. Display cached versions even if the optional layer
# accounting below is unsupported. Match immutable IDs as well as tagged references.
set -eu
export LC_ALL=C
sock=/run/k3s/containerd/containerd.sock
cri() { timeout 4 sudo -n /usr/local/bin/crictl --runtime-endpoint "unix://$sock" --timeout 3s "$@"; }
ctr() { timeout 4 sudo -n /usr/local/bin/ctr --address "$sock" --namespace k8s.io "$@"; }
images=$(cri images -o json | jq -ce '[.images[] |
  . as $im | .repoTags[]? | select(test("/seabass-server:[0-9]{1,12}-0-shipping$")) |
  {build:(split(":")|last|split("-")|first|tonumber),bytes:($im.size|tonumber),
   refs:([$im.id,$im.repoTags[]?,$im.repoDigests[]?]|map(select(type=="string" and length>0)))}]
  | select(length>0 and length<=64)')
cri ps -a -o json | jq -ce --argjson images "$images" '
  .containers as $all | select($all|type=="array") |
  $images[] | . as $im |
  [$all[] | . as $c | select($im.refs | any(.==$c.imageRef or .==$c.image.image or .==$c.imageId))] as $refs |
  {kind:"image",build,bytes,refs:($refs|length),running:([$refs[]|select(.state=="CONTAINER_RUNNING")]|length)}'
echo INVENTORY
# Only truncated digests and allocated block counts leave the host. No manifests,
# registry URLs, paths, layer contents or per-container identifiers.
ctr images ls | awk '$3 ~ /^sha256:/ {
  tag="other"
  if($1~/\/seabass-server:[0-9]+-0-shipping$/){split($1,a,":");split(a[length(a)],b,"-");tag=b[1]}
  else if($1~/^sha256:/ || $1~/@sha256:/)tag="alias"
  if(++n<=256)print "I",tag,substr($3,8,20)
} END{if(n>256 || !n)print "SKIP"}'
ctr content ls | awk '$1~/^sha256:/ && ++n<=2048 {
  printf "C %s",substr($1,8,20); k=split($NF,a,",")
  for(i=1;i<=k;i++)if(a[i]~/^containerd.io\/gc.ref.content.*=sha256:/){
    split(a[i],b,"sha256:");printf " %s",substr(b[2],1,20)}
  print ""
} END{if(n>2048 || !n)print "SKIP"}'
timeout 4 sudo -n sh -s <<'SIZES'
set -eu
base=/var/lib/rancher/k3s/agent/containerd
set -- "$base"/io.containerd.content.v1.content/blobs/sha256/*
[ "$#" -le 2048 ] || exit 1
stat -c '%n %b %Z' "$@" | awk '{split($1,a,"/");print "B",substr(a[length(a)],1,20),$2,$3}'
# Known archive and binary locations only, no recursive traversal or active mounts.
set -- "$base"/io.containerd.snapshotter.v1.overlayfs/snapshots/*/fs/home/dune/server/DuneSandbox/Content/Paks/* \
       "$base"/io.containerd.snapshotter.v1.overlayfs/snapshots/*/fs/home/dune/server/DuneSandbox/Binaries/Linux/*
[ "$#" -le 2048 ] || exit 1
stat -c '%n %b %d:%i %Z' "$@" | awk 'NF==4 && !seen[$3]++{
  split($1,a,"/fs/");k=a[1];sum[k]+=$2;if($1~/\/Paks\//)p[k]=1;if(t[k]<$4)t[k]=$4
}END{for(k in sum)printf "S %d %.0f %.0f\n",p[k],sum[k],t[k]}'
SIZES
echo END
