$ErrorActionPreference = "Stop"
$Region = "us-east-1"
$BucketName = "rate-limit-gateway-24110239-us-east-1"
$ProjectTag = "rate-limited-api-gateway"
$OwnerTag = "24110239-DinhDucKhang"

Write-Host "=== 1. Xac minh danh tinh AWS Learner Lab ===" -ForegroundColor Cyan
aws sts get-caller-identity --no-cli-pager

Write-Host "`n=== 2. Kiem tra IAM Role LabRole ===" -ForegroundColor Cyan
aws iam get-role --role-name LabRole --no-cli-pager
aws iam list-attached-role-policies --role-name LabRole --no-cli-pager

Write-Host "`n=== 3. Khao sat Default VPC tai $Region ===" -ForegroundColor Cyan
aws ec2 describe-vpcs --filters "Name=isDefault,Values=true" --region $Region --no-cli-pager

Write-Host "`n=== 4. Khoi tao S3 Bucket nen tang tai $Region ===" -ForegroundColor Cyan
aws s3api create-bucket --bucket $BucketName --region $Region --no-cli-pager

aws s3api put-public-access-block `
  --bucket $BucketName `
  --public-access-block-configuration "BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true" `
  --region $Region `
  --no-cli-pager

aws s3api put-bucket-tagging `
  --bucket $BucketName `
  --tagging "TagSet=[{Key=Project,Value=$ProjectTag},{Key=Owner,Value=$OwnerTag}]" `
  --region $Region `
  --no-cli-pager

Write-Host "`n=== 5. Xac minh Tags & Block Public Access ===" -ForegroundColor Green
aws s3api get-bucket-tagging --bucket $BucketName --region $Region --no-cli-pager
aws s3api get-public-access-block --bucket $BucketName --region $Region --no-cli-pager