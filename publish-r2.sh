#!/bin/sh
# publish-r2.sh — sync a split-layout build to Cloudflare R2 (S3-compatible).
#
# Uploads ONLY the two source trees; the site root landing page (index.html /
# 404.html / repo.pub) is NOT pushed here (it stays on Cloudflare Pages). This
# is a real incremental sync: aws s3 sync compares key/size/etag and transfers
# only what changed. --delete is safe because the local build is a complete,
# deterministic mirror of each prefix (see doc/SITE_STRUCTURE_V2.md §3).
#
# Credentials come from the ENVIRONMENT — never hardcode them here, never commit
# them. Typical invocation (values are yours, not in this repo):
#
#   export AWS_ACCESS_KEY_ID=...            # R2 S3 token access key id
#   export AWS_SECRET_ACCESS_KEY=...        # R2 S3 token secret
#   export R2_ENDPOINT="https://<acct>.r2.cloudflarestorage.com"
#   export R2_BUCKET="eop-repo"
#   ./repo/publish-r2.sh --site /tmp/site2            # real publish
#   ./repo/publish-r2.sh --site /tmp/site2 --dry-run  # preview only
#
# Flags:
#   --site DIR         build output root (default: /tmp/site2)
#   --bucket NAME      override R2_BUCKET
#   --endpoint URL     override R2_ENDPOINT
#   --dry-run          print what would transfer; change nothing
#   -h|--help          this help
#
# Prefixes synced (must exist under --site):
#   <site>/eworkos        -> s3://$R2_BUCKET/eworkos
#   <site>/eworkos-ports  -> s3://$R2_BUCKET/eworkos-ports
#
# rclone alternative (same effect), if you prefer it over the aws CLI:
#   rclone sync <site>/eworkos       r2:$R2_BUCKET/eworkos       --delete
#   rclone sync <site>/eworkos-ports r2:$R2_BUCKET/eworkos-ports --delete
set -eu

SITE=/tmp/site2
DRYRUN=0
BUCKET=${R2_BUCKET:-}
ENDPOINT=${R2_ENDPOINT:-}

while [ $# -gt 0 ]; do
  case "$1" in
    --site) SITE=$2; shift 2 ;;
    --bucket) BUCKET=$2; shift 2 ;;
    --endpoint) ENDPOINT=$2; shift 2 ;;
    --dry-run) DRYRUN=1; shift ;;
    -h|--help) sed -n '1,40p' "$0"; exit 0 ;;
    *) echo "publish-r2.sh: unknown argument: $1" >&2; exit 2 ;;
  esac
done

# ---- preflight ------------------------------------------------------------
command -v aws >/dev/null 2>&1 || {
  echo "publish-r2.sh: 'aws' CLI not found. Install awscli, or use the rclone" >&2
  echo "  alternative documented at the top of this script." >&2
  exit 1
}
[ -n "$BUCKET" ]   || { echo "publish-r2.sh: set R2_BUCKET or pass --bucket" >&2; exit 1; }
[ -n "$ENDPOINT" ] || { echo "publish-r2.sh: set R2_ENDPOINT or pass --endpoint" >&2; exit 1; }
[ -n "${AWS_ACCESS_KEY_ID:-}" ]     || { echo "publish-r2.sh: AWS_ACCESS_KEY_ID not set" >&2; exit 1; }
[ -n "${AWS_SECRET_ACCESS_KEY:-}" ] || { echo "publish-r2.sh: AWS_SECRET_ACCESS_KEY not set" >&2; exit 1; }

for p in eworkos eworkos-ports; do
  [ -d "$SITE/$p" ] || { echo "publish-r2.sh: missing $SITE/$p — build with --split-arch first" >&2; exit 1; }
done

DRY=""
[ "$DRYRUN" -eq 1 ] && DRY="--dryrun" && echo "[publish-r2] DRY RUN (no changes will be made)"

sync_one() {
  src=$1; dst=$2
  echo "[publish-r2] sync $src -> s3://$BUCKET/$dst"
  # shellcheck disable=SC2086
  aws s3 sync "$src" "s3://$BUCKET/$dst" \
      --delete \
      --endpoint-url "$ENDPOINT" \
      --only-show-errors \
      $DRY
}

sync_one "$SITE/eworkos"       "eworkos"
sync_one "$SITE/eworkos-ports" "eworkos-ports"

echo "[publish-r2] done."
