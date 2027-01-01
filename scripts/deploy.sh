#!/usr/bin/env bash
set -euo pipefail

REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-us-east-1}}"
BUCKET="${ARTIFACTS_BUCKET:-rate-limit-gateway-24110239-us-east-1}"
STACK_NAME="${STACK_NAME:-rate-limited-api-gateway-stack}"
SSM_PARAM="${SSM_PARAM:-/rate-limit-gateway/mock-api-key}"
PROJECT_TAG="${PROJECT_TAG:-rate-limited-api-gateway}"
OWNER_TAG="${OWNER_TAG:-24110239-DinhDucKhang}"
ENV_PREFIX="${ENV_PREFIX:-rlg}"
REQUIRE_API_KEY="${REQUIRE_API_KEY:-true}"
ENABLE_ACCESS_LOG="${ENABLE_ACCESS_LOG:-false}"
if [ -z "${ALERT_EMAIL+x}" ]; then
  ALERT_EMAIL=""
  EXISTING_EMAIL="$(aws cloudformation describe-stacks \
    --stack-name "$STACK_NAME" \
    --region "$REGION" \
    --query "Stacks[0].Parameters[?ParameterKey=='AlertEmail'].ParameterValue | [0]" \
    --output text \
    --no-cli-pager 2>/dev/null || true)"
  if [ -n "$EXISTING_EMAIL" ] && [ "$EXISTING_EMAIL" != "None" ]; then
    ALERT_EMAIL="$EXISTING_EMAIL"
    echo "-> Giu nguyen AlertEmail hien co tren stack: ${ALERT_EMAIL}"
  fi
fi
LAMBDA_RUNTIME="${LAMBDA_RUNTIME:-nodejs22.x}"
ZIP_FILE="dist/gateway-v3.zip"

echo "=== 1. Kiem tra cu phap JS & chay Unit Test cuc bo ==="
npm run lint:syntax
npm test

echo "=== 2. Kiem tra tinh hop le CloudFormation template ==="
aws cloudformation validate-template \
  --template-body file://infra/template.yaml \
  --region "$REGION" \
  --no-cli-pager >/dev/null
echo "-> Template hop le."

echo "=== 3. Kiem tra & gan Tag cho SSM SecureString ($SSM_PARAM) ==="
aws ssm get-parameter \
  --name "$SSM_PARAM" \
  --region "$REGION" \
  --query "Parameter.Name" \
  --output text \
  --no-cli-pager >/dev/null
aws ssm add-tags-to-resource \
  --resource-type "Parameter" \
  --resource-id "$SSM_PARAM" \
  --tags Key=Project,Value="$PROJECT_TAG" Key=Owner,Value="$OWNER_TAG" \
  --region "$REGION" \
  --no-cli-pager || echo "-> Canh bao: khong the cap nhat tag cho SSM Parameter (bo qua)."

echo "=== 4. Cau hinh S3 (Versioning, SSE-S3, HTTPS-only Policy & Lifecycle) ==="
aws s3api put-bucket-versioning \
  --bucket "$BUCKET" \
  --versioning-configuration Status=Enabled \
  --region "$REGION" \
  --no-cli-pager
aws s3api put-bucket-encryption \
  --bucket "$BUCKET" \
  --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}' \
  --region "$REGION" \
  --no-cli-pager
aws s3api put-bucket-policy \
  --bucket "$BUCKET" \
  --policy "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"DenyInsecureTransport\",\"Effect\":\"Deny\",\"Principal\":\"*\",\"Action\":\"s3:*\",\"Resource\":[\"arn:aws:s3:::${BUCKET}\",\"arn:aws:s3:::${BUCKET}/*\"],\"Condition\":{\"Bool\":{\"aws:SecureTransport\":\"false\"}}}]}" \
  --region "$REGION" \
  --no-cli-pager
aws s3api put-bucket-lifecycle-configuration \
  --bucket "$BUCKET" \
  --lifecycle-configuration '{"Rules":[{"ID":"CleanupOldBuildVersions","Status":"Enabled","Filter":{"Prefix":"builds/"},"NoncurrentVersionExpiration":{"NoncurrentDays":30},"AbortIncompleteMultipartUpload":{"DaysAfterInitiation":7}},{"ID":"CleanupOldTemplateVersions","Status":"Enabled","Filter":{"Prefix":"infra/"},"NoncurrentVersionExpiration":{"NoncurrentDays":30}}]}' \
  --region "$REGION" \
  --no-cli-pager

echo "=== 5. Dong goi ma nguon Lambda (.zip) & tinh ma bam SHA-256 ==="
mkdir -p dist
rm -f "$ZIP_FILE"
zip -qr "$ZIP_FILE" package.json src/
if command -v sha256sum >/dev/null 2>&1; then
  CODE_HASH="$(sha256sum "$ZIP_FILE" | cut -c1-12)"
else
  CODE_HASH="$(shasum -a 256 "$ZIP_FILE" | cut -c1-12)"
fi
S3_KEY="builds/gateway-v3-${CODE_HASH}.zip"
echo "-> Package S3 Key: s3://${BUCKET}/${S3_KEY}"

echo "=== 6. Upload goi .zip & backup template.yaml len S3 ==="
aws s3 cp "$ZIP_FILE" "s3://${BUCKET}/${S3_KEY}" --region "$REGION" --no-cli-pager
aws s3 cp infra/template.yaml "s3://${BUCKET}/infra/template.yaml" --region "$REGION" --no-cli-pager

echo "=== 7. Trien khai CloudFormation Stack ($STACK_NAME) ==="
aws cloudformation deploy \
  --template-file infra/template.yaml \
  --stack-name "$STACK_NAME" \
  --region "$REGION" \
  --no-fail-on-empty-changeset \
  --parameter-overrides \
    EnvPrefix="$ENV_PREFIX" \
    ArtifactsBucket="$BUCKET" \
    LambdaZipKey="$S3_KEY" \
    LambdaRuntime="$LAMBDA_RUNTIME" \
    MockApiKeyParamName="$SSM_PARAM" \
    RequireIngressApiKey="$REQUIRE_API_KEY" \
    EnableApiAccessLog="$ENABLE_ACCESS_LOG" \
    AlertEmail="$ALERT_EMAIL" \
    ProjectTag="$PROJECT_TAG" \
    OwnerTag="$OWNER_TAG" \
  --tags Project="$PROJECT_TAG" Owner="$OWNER_TAG" \
  --no-cli-pager

echo "=== 8. Kiem tra & bat lai SQS Event Source Mapping (chong drift sau End Lab) ==="
for role in high low; do
  FN="${ENV_PREFIX}-consumer-${role}"
  QUEUE_SUFFIX=":${ENV_PREFIX}-${role}-priority-queue"
  ROW="$(aws lambda list-event-source-mappings \
    --function-name "$FN" \
    --region "$REGION" \
    --query "EventSourceMappings[?EventSourceArn != null && ends_with(EventSourceArn, '${QUEUE_SUFFIX}')].[UUID,State,StateTransitionReason] | [0]" \
    --output text \
    --no-cli-pager)"

  if [ -z "$ROW" ] || [ "$ROW" = "None" ]; then
    echo "LOI: Khong tim thay SQS Event Source Mapping cho ${FN} (${QUEUE_SUFFIX})." >&2
    exit 1
  fi

  IFS=$'\t' read -r UUID STATE REASON <<< "$ROW"
  if [ -z "$UUID" ] || [ "$UUID" = "None" ] || [ -z "$STATE" ] || [ "$STATE" = "None" ]; then
    echo "LOI: Thong tin ESM khong hop le cho ${FN} (raw: ${ROW})." >&2
    exit 1
  fi
  if [ "$REASON" = "None" ]; then
    REASON="N/A"
  fi

  echo "-> ${FN}: UUID=${UUID} | State=${STATE} | Reason=${REASON:-N/A}"

  if [ "$STATE" = "Disabling" ]; then
    echo "-> Cho ${FN} chuyen tu Disabling sang Disabled..."
    for _ in $(seq 1 12); do
      sleep 5
      STATE="$(aws lambda get-event-source-mapping --uuid "$UUID" --region "$REGION" --query "State" --output text --no-cli-pager)"
      if [ "$STATE" = "Disabled" ]; then
        break
      fi
    done
    if [ "$STATE" = "Disabling" ]; then
      echo "LOI: ESM cua ${FN} van dang Disabling sau ~60s." >&2
      exit 1
    fi
  fi

  if [ "$STATE" = "Disabled" ]; then
    echo "-> Dang bat lai ESM cho ${FN} ($UUID)..."
    aws lambda update-event-source-mapping \
      --uuid "$UUID" \
      --enabled \
      --region "$REGION" \
      --no-cli-pager >/dev/null
  fi

  if [ "$STATE" != "Enabled" ]; then
    for _ in $(seq 1 12); do
      STATE="$(aws lambda get-event-source-mapping --uuid "$UUID" --region "$REGION" --query "State" --output text --no-cli-pager)"
      if [ "$STATE" = "Enabled" ]; then
        echo "-> ${FN}: ESM da san sang (State=Enabled)."
        break
      fi
      sleep 5
    done
    if [ "$STATE" != "Enabled" ]; then
      echo "LOI: ESM cua ${FN} chua dat Enabled sau ~60s (State=${STATE})." >&2
      exit 1
    fi
  fi
done

echo "=== 9. Xuat URL Endpoint & Outputs ==="
aws cloudformation describe-stacks \
  --stack-name "$STACK_NAME" \
  --region "$REGION" \
  --query "Stacks[0].Outputs" \
  --output table \
  --no-cli-pager
