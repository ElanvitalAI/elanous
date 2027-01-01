#!/bin/bash
# WORKER-IMAGE-COMPLETE: a smaller disk for an image. A disk made from an image is never smaller than the image, and a bake starts from the image
# before it, so a size once grown stays (12-23: 500 GB for 170 used). This copies the newest image of one family to a new disk of <gb> and makes an
# image of it in another family. The next bake starts there and proves it by its own boot test. Nothing that exists is changed or deleted.
# usage: golden-shrink.sh <source family> <target family> <gb> [--apply]
set -u
SRC=${1:?source family}; DST=${2:?target family}; GB=${3:?gb}; APPLY=${4:-}
[[ $SRC =~ ^[a-z][a-z0-9-]+$ && $DST =~ ^[a-z][a-z0-9-]+$ && $GB =~ ^[1-9][0-9]+$ && $SRC != "$DST" ]] || { echo "usage: golden-shrink.sh <source family> <target family> <gb> [--apply]" >&2; exit 2; }
P=${DR_GCP_PROJECT:-example-project}; Z=${DR_GCP_ZONE:-asia-northeast3-a}; N=$DST-shrink-$(TZ=Asia/Seoul date +%Y%m%d-%H%M)
G(){ gcloud --project="$P" --quiet "$@"; }
say(){ echo "[shrink $(TZ=Asia/Seoul date +%T)] $*"; }
IMG=$(G compute images describe-from-family "$SRC" --format='value(name)') && [ -n "$IMG" ] || { say "no image in $SRC"; exit 1; }
say "$IMG → $N ($GB GB, family $DST)"
[ "$APPLY" = --apply ] || { say "dry run"; exit 0; }
cleanup(){ G compute instances delete "$N" --zone "$Z" --delete-disks=all >/dev/null 2>&1; for d in "$N-from" "$N-to"; do G compute disks delete "$d" --zone "$Z" >/dev/null 2>&1; done; }
trap cleanup EXIT
fail(){ say "failed: $*"; exit 1; }
# Small files are read all over the source. A standard disk is faster the larger it is, and it stays out of the region's SSD limit, which the
# spots fill (12-24: 10,000 GB): so the source is a large standard disk for the hour of the copy.
G compute instances create "$N" --zone "$Z" --machine-type "${DR_SHRINK_MACHINE:-e2-standard-4}" --image-family ubuntu-2404-lts-amd64 --image-project ubuntu-os-cloud --boot-disk-type pd-standard \
  --create-disk="name=$N-from,image=$IMG,size=${DR_SHRINK_FROM_GB:-2000}GB,type=pd-standard,auto-delete=yes,device-name=from" --create-disk="name=$N-to,size=${GB}GB,type=pd-balanced,auto-delete=yes,device-name=to" \
  --no-service-account --no-scopes --labels role=hq-golden-builder,owner=guardian,cell=dr-golden-image --metadata enable-oslogin=FALSE >/dev/null || fail "machine"
# gcloud writes its own notes among the answer's lines; they hid the reason of a failed copy (12-24)
on(){ local o r; o=$(G compute ssh "$N" --zone "$Z" --tunnel-through-iap --command "$1" 2>/dev/null); r=$?; echo "$o" | grep -v '^Using private SSH key'; return $r; }
# A new machine answers ssh after its first boot, at most 5 minutes
for _ in $(seq 1 30); do on 'echo SSH-OK' | grep -q SSH-OK && break; sleep 10; done
# The same partition numbers and ids: GRUB and the kernel find the root by them. Only the root is smaller; the rest is copied as it is.
WORK=$(cat <<'GUEST'
set -euo pipefail
A=/dev/disk/by-id/google-from; B=/dev/disk/by-id/google-to
# The disks appear a moment after boot
until [ -e $A-part1 ] && [ -e $B ]; do sleep 1; done
sfdisk -d $A | sed -E '/^last-lba/d; /^first-lba/d; /^device/d; /google-from-part1 |[0-9a-z]+1 :/ s/size= *[0-9]+, //' | sed -E 's#^/dev/[^ ]*[^0-9]([0-9]+) :#\1 :#' > /tmp/table
sfdisk --wipe always $B < /tmp/table; partprobe $B; udevadm settle
for n in 14 15 16; do dd if=$A-part$n of=$B-part$n bs=1M status=none; done
eval "$(blkid -o export $A-part1 | grep -E '^(LABEL|UUID)=')"
mkfs.ext4 -q -F -L "$LABEL" -U "$UUID" $B-part1
mkdir -p /mnt/a /mnt/b; mount -o ro,noload $A-part1 /mnt/a; mount -o noatime,commit=120 $B-part1 /mnt/b
used=$(df -BG --output=used /mnt/a | tail -1 | tr -dc 0-9); echo "USED $used GB"
# -S: /var/log/lastlog and its like are long files with holes; copied whole they filled the smaller disk (12-24)
rsync -aHAXSx --numeric-ids --whole-file /mnt/a/ /mnt/b/
a=$(find /mnt/a -xdev | wc -l); b=$(find /mnt/b -xdev | wc -l); echo "ENTRIES $a $b"; [ "$a" = "$b" ] || { diff <(cd /mnt/a && find . -xdev | sort) <(cd /mnt/b && find . -xdev | sort) | head -8; exit 1; }
umount /mnt/a /mnt/b; e2fsck -fp $B-part1 >/dev/null || [ $? = 1 ]; sync; echo SHRINK-OK
GUEST
)
# Let the copy detach before ssh ends
out=$(on "echo $(printf '%s' "$WORK" | base64 | tr -d '\n') | base64 -d > /tmp/w.sh; sudo nohup bash /tmp/w.sh > /tmp/w.out 2>&1 </dev/null & sleep 1") || fail "start: $out"
# The copy takes minutes to hours; each look is one ssh
while :; do sleep 60; out=$(on 'tail -n 6 /tmp/w.out; pgrep -f "^(sudo )?(nohup )?bash /tmp/w.sh" >/dev/null || echo ENDED; df -BG --output=used /mnt/b 2>/dev/null | tail -1'); say "$(echo "$out" | tr '\n' ' ' | cut -c1-200)"
  echo "$out" | grep -q '^SHRINK-OK' && break; echo "$out" | grep -q '^ENDED' && { say "last lines: $(on 'tail -n 30 /tmp/w.out; df -h /mnt/a /mnt/b; sudo dmesg | tail -5' | tr '\n' '|' | cut -c1-3000)"; fail "copy"; }; done
G compute instances stop "$N" --zone "$Z" >/dev/null || fail "stop"
sha=$(G compute images describe "$IMG" --format='value(labels.sha)')
G compute images create "$N" --source-disk="$N-to" --source-disk-zone="$Z" --storage-location="${Z%-*}" --family="$DST" --guest-os-features=UEFI_COMPATIBLE,VIRTIO_SCSI_MULTIQUEUE,GVNIC \
  --labels="role=hq,cell=dr-golden-image,sha=${sha:-unknown},built_from=$(echo "$IMG" | cut -c1-60)" >/dev/null || fail "image"
say "done image=$N gb=$GB"
