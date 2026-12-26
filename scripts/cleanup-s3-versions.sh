#!/usr/bin/env bash
set -euo pipefail

REGION="${AWS_REGION:-us-east-1}"
BUCKET="${ARTIFACTS_BUCKET:-rate-limit-gateway-24110239-us-east-1}"

echo "=== Xoa toan bo object Versions & DeleteMarkers tren s3://${BUCKET} (${REGION}) ==="
aws s3api list-object-versions \
  --bucket "$BUCKET" \
  --region "$REGION" \
  --query 'Versions[].[Key,VersionId]' \
  --output text \
  --no-cli-pager |
while IFS=$'\t' read -r key vid; do
  if [ "$key" = "None" ] || [ -z "$key" ] || [ "$vid" = "None" ] || [ -z "$vid" ]; then
    continue
  fi
  echo "  -> Deleting Version: $key ($vid)"
  aws s3api delete-object \
    --bucket "$BUCKET" \
    --key "$key" \
    --version-id "$vid" \
    --region "$REGION" \
    --no-cli-pager >/dev/null
done

aws s3api list-object-versions \
  --bucket "$BUCKET" \
  --region "$REGION" \
  --query 'DeleteMarkers[].[Key,VersionId]' \
  --output text \
  --no-cli-pager |
while IFS=$'\t' read -r key vid; do
  if [ "$key" = "None" ] || [ -z "$key" ] || [ "$vid" = "None" ] || [ -z "$vid" ]; then
    continue
  fi
  echo "  -> Deleting DeleteMarker: $key ($vid)"
  aws s3api delete-object \
    --bucket "$BUCKET" \
    --key "$key" \
    --version-id "$vid" \
    --region "$REGION" \
    --no-cli-pager >/dev/null
done

echo "=== Xac minh S3 Bucket da trong hoan toan ==="
aws s3api list-object-versions \
  --bucket "$BUCKET" \
  --region "$REGION" \
  --query '{Versions: Versions, DeleteMarkers: DeleteMarkers}' \
  --no-cli-pager
echo "(Luu y: Script chi lam rong object/version, giu lai vo bucket. Neu muon xoa han bucket, chay: aws s3 rb s3://${BUCKET} --region ${REGION})"
