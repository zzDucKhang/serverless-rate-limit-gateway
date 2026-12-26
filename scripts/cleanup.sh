#!/usr/bin/env bash
set -euo pipefail

REGION="${AWS_REGION:-us-east-1}"
STACK_NAME="${STACK_NAME:-rate-limited-api-gateway-stack}"

echo "=== Xoa toan bo CloudFormation Stack ($STACK_NAME) tai $REGION ==="
aws cloudformation delete-stack \
  --stack-name "$STACK_NAME" \
  --region "$REGION" \
  --no-cli-pager
aws cloudformation wait stack-delete-complete \
  --stack-name "$STACK_NAME" \
  --region "$REGION" \
  --no-cli-pager
echo "Da xoa sach toan bo tai nguyen trong stack thanh cong!"
echo "(Bucket S3 nen tang va SSM Parameter van duoc giu lai de tai trien khai nhanh.)"
