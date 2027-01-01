#!/usr/bin/env bash
set -euo pipefail

REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-us-east-1}}"
STACK_NAME="${STACK_NAME:-rate-limited-api-gateway-stack}"
ENV_PREFIX="${ENV_PREFIX:-rlg}"

echo "=== 1. Xoa toan bo CloudFormation Stack (${STACK_NAME}) tai ${REGION} ==="
aws cloudformation delete-stack \
  --stack-name "$STACK_NAME" \
  --region "$REGION" \
  --no-cli-pager

aws cloudformation wait stack-delete-complete \
  --stack-name "$STACK_NAME" \
  --region "$REGION" \
  --no-cli-pager

echo "=== 2. Kiem tra & don CloudWatch Log Groups con sot (neu co) ==="
# Doi ngan de tranh Lambda flush log muon ngay sau khi stack xoa
sleep 5

LOG_GROUPS=(
  "/aws/lambda/${ENV_PREFIX}-producer"
  "/aws/lambda/${ENV_PREFIX}-consumer-high"
  "/aws/lambda/${ENV_PREFIX}-consumer-low"
  "/aws/lambda/${ENV_PREFIX}-mock-api"
  "/aws/apigateway/${ENV_PREFIX}-ingress-gateway-api-prod"
)

for lg in "${LOG_GROUPS[@]}"; do
  EXISTS="$(aws logs describe-log-groups \
    --log-group-name-prefix "$lg" \
    --region "$REGION" \
    --query "logGroups[?logGroupName=='${lg}'].logGroupName | [0]" \
    --output text \
    --no-cli-pager)"
  if [ -n "$EXISTS" ] && [ "$EXISTS" != "None" ]; then
    echo "  -> Xoa Log Group con sot: ${lg}"
    aws logs delete-log-group \
      --log-group-name "$lg" \
      --region "$REGION" \
      --no-cli-pager
  fi
done

echo "Da xoa sach toan bo tai nguyen trong stack thanh cong!"
echo "(Bucket S3 nen tang va SSM Parameter van duoc giu lai de tai trien khai nhanh.)"
