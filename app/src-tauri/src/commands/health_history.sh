# Explicit history request only. No full log transfer, follow, rotation or saved files.
set -eu
export LC_ALL=C
[ "$(date +%z)" = "+0000" ] || exit 1
sudo -n test -f /var/log/k3s.log
# Preserve only structured klog event times and counts. Require both storage
# reclamation and an explicit no-eviction result before reporting a recovery.
timeout 8 sudo -n nice -n 19 tail -c 37748736 /var/log/k3s.log | nice -n 19 awk '
 /^[IWEF][0-9][0-9][0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9]/ {
   seen=1
   if(index($0,"Eviction manager: attempting to reclaim") && index($0,"ephemeral-storage")){
     started=substr($0,2,4) substr($0,7,8);n=0;next
   }
   if(!started)next
   if(index($0,"Removing image to free bytes"))n++
   if(index($0,"Eviction manager: able to reduce resource pressure without evicting pods.") && index($0,"ephemeral-storage")){
     if(n>0)print "H",started,substr($0,2,4) substr($0,7,8),n
     started=""
   }
 }
 END{if(seen)print "END"}' | tail -n 33
