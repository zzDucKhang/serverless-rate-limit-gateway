#!/usr/bin/env bash
set -euo pipefail

REGION="us-east-1"
BUCKET="rate-limit-gateway-24110239-us-east-1"
STACK_NAME="rate-limited-api-gateway-stack"
SSM_PARAM="/rate-limit-gateway/mock-api-key"
REQUIRE_API_KEY="${REQUIRE_API_KEY:-false}"
LAMBDA_RUNTIME="${LAMBDA_RUNTIME:-nodejs22.x}"
ZIP_FILE="dist/gateway-v2.zip"

echo "=== 1. Chay Unit Test cuc bo ==="
npm test

echo "=== 2. Kiem tra SSM SecureString ($SSM_PARAM) ==="
aws ssm get-parameter --name "$SSM_PARAM" --region "$REGION" --query "Parameter.Name" --output text --no-cli-pager >/dev/null

echo "=== 3. Bat S3 Versioning & SSE-S3 tren bucket nen tang ==="
aws s3api put-bucket-versioning \
  --bucket "$BUCKET" \
  --versioning-configuration Status=Enabled \
  --region "$REGION" --no-cli-pager
aws s3api put-bucket-encryption \
  --bucket "$BUCKET" \
  --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}' \
  --region "$REGION" --no-cli-pager

echo "=== 4. Dong goi ma nguon Lambda (.zip) & tinh ma bam ==="
mkdir -p dist
rm -f "$ZIP_FILE"
zip -qr "$ZIP_FILE" package.json src/

if command -v sha256sum >/dev/null 2>&1; then
  CODE_HASH="$(sha256sum "$ZIP_FILE" | cut -c1-12)"
else
  CODE_HASH="$(shasum -a 256 "$ZIP_FILE" | cut -c1-12)"
fi
S3_KEY="builds/gateway-v2-${CODE_HASH}.zip"
echo "-> Package S3 Key: s3://${BUCKET}/${S3_KEY}"

echo "=== 5. Upload goi .zip & template.yaml len S3 ==="
aws s3 cp "$ZIP_FILE" "s3://${BUCKET}/${S3_KEY}" --region "$REGION" --no-cli-pager
aws s3 cp infra/template.yaml "s3://${BUCKET}/infra/template.yaml" --region "$REGION" --no-cli-pager

echo "=== 6. Trien khai CloudFormation Stack ($STACK_NAME) ==="
aws cloudformation deploy \
  --template-file infra/template.yaml \
  --stack-name "$STACK_NAME" \
  --region "$REGION" \
  --parameter-overrides \
    ArtifactsBucket="$BUCKET" \
    LambdaZipKey="$S3_KEY" \
    LambdaRuntime="$LAMBDA_RUNTIME" \
    MockApiKeyParamName="$SSM_PARAM" \
    RequireIngressApiKey="$REQUIRE_API_KEY" \
  --tags Project=rate-limited-api-gateway Owner=24110239-DinhDucKhang \
  --no-cli-pager

echo "=== 7. Lay URL Endpoint & Outputs ==="
aws cloudformation describe-stacks \
  --stack-name "$STACK_NAME" \
  --region "$REGION" \
  --query "Stacks[0].Outputs" \
  --output table \
  --no-cli-pager