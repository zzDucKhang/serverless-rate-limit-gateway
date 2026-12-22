# Calling Rate-Limited External APIs with Priority Queues and Token Bucket (`rate-limited-api-gateway`)
- **Học phần:** Điện toán đám mây (`CLCO332779_01UTExMC` – Đợt 2, HK1 2026–2027)
- **Giảng viên hướng dẫn:** TS. Huỳnh Xuân Phụng
- **Sinh viên thực hiện:** Đinh Đức Khang – MSSV: `24110239` (Nhóm: Serverless)
- **Môi trường triển khai:** AWS Academy Learner Lab `[197937]` — Account ID: `381491897911` — Region: `us-east-1`
---
## Điều hướng hồ sơ dự án
| Hạng mục | Tài liệu / Đường dẫn | Trạng thái |
| :--- | :--- | :---: |
| **Báo cáo kỹ thuật Tuần 1** | [`docs/week1/report.md`](docs/week1/report.md) · [`docs/week1/tasks.md`](docs/week1/tasks.md) | Hoàn thành |
| **Sơ đồ Kiến trúc & Sequence v1** | [`architecture-v1.drawio.xml`](docs/week1/architecture-v1.drawio.xml) · [`sequence-flow-v1.drawio.xml`](docs/week1/sequence-flow-v1.drawio.xml) · [`images/`](docs/week1/images/) | Hoàn thành |
| **Báo cáo kỹ thuật Tuần 2 (v2.1)** | [`docs/week2/report.md`](docs/week2/report.md) · [`docs/week2/tasks.md`](docs/week2/tasks.md) | Hoàn thành |
| **Sơ đồ Kiến trúc & Sequence v2** | [`architecture-v2.drawio.xml`](docs/week2/architecture-v2.drawio.xml) · [`sequence-flow-v2.drawio.xml`](docs/week2/sequence-flow-v2.drawio.xml) · [`images/`](docs/week2/images/) | Hoàn thành |
| **Sơ đồ Kiến trúc & Sequence v3** | [`architecture-v3.drawio.xml`](docs/week3/architecture-v3.drawio.xml) · [`sequence-flow-v3.drawio.xml`](docs/week3/sequence-flow-v3.drawio.xml) · [`images/`](docs/week3/images/) | Đã cập nhật |
| **Nhật ký công việc (Appendix A)** | [`logs/week1.md`](logs/week1.md) (`14.5h`) · [`logs/week2.md`](logs/week2.md) (`15.0h`) — Lũy kế: **`29.5h`** | Hoàn thành |
| **Khai báo sử dụng AI (Appendix B)** | [`AI_USAGE.md`](AI_USAGE.md) | Hoàn thành |
| **Minh chứng thực tế (Screenshots)** | [`evidence/week1/`](evidence/week1/) (`08` ảnh) · [`evidence/week2/`](evidence/week2/) (`11` ảnh) | Đang cập nhật Tuần 3 |
| **Mã nguồn & Kiểm thử tự động (v3)** | [`src/`](src/) · Unit Test `16/16` ([`token-bucket.test.mjs`](tests/token-bucket.test.mjs)) · Integration Test v3 ([`week3-integration-test.mjs`](tests/week3-integration-test.mjs)) | Đang kiểm chứng AWS |
| **Hạ tầng IaC & Script CLI (v3)** | [`infra/template.yaml`](infra/template.yaml) (`41` tài nguyên mặc định; `42–43` nếu bật `AlertEmail` / `EnableApiAccessLog`) · [`scripts/deploy.sh`](scripts/deploy.sh) · [`scripts/cleanup.sh`](scripts/cleanup.sh) · [`scripts/cleanup-s3-versions.sh`](scripts/cleanup-s3-versions.sh) | Hoàn thiện |
---
## Cấu trúc thư mục kho mã nguồn
```text
serverless-rate-limit-gateway/
├── .gitignore
├── package.json
├── README.md                           # Tổng quan dự án, hướng dẫn deploy & cleanup
├── AI_USAGE.md                         # Bảng khai báo sử dụng AI chuẩn Appendix B
├── logs/                               # Nhật ký công việc hằng tuần chuẩn Appendix A (>= 8h/tuần)
│   ├── week1.md
│   └── week2.md
├── docs/                               # Báo cáo kỹ thuật & sơ đồ kiến trúc
│   ├── week1/
│   │   ├── architecture-v1.drawio.xml
│   │   ├── sequence-flow-v1.drawio.xml
│   │   ├── images/
│   │   │   ├── architecture-v1.drawio.png
│   │   │   └── sequence-flow-v1.drawio.png
│   │   ├── report.md
│   │   └── tasks.md
│   ├── week2/
│   │   ├── architecture-v2.drawio.xml
│   │   ├── sequence-flow-v2.drawio.xml
│   │   ├── images/
│   │   │   ├── architecture-v2.drawio.png
│   │   │   └── sequence-flow-v2.drawio.png
│   │   ├── report.md
│   │   └── tasks.md
│   └── week3/
│       ├── architecture-v3.drawio.xml
│       ├── sequence-flow-v3.drawio.xml
│       └── images/
│           ├── architecture-v3.drawio.png
│           └── sequence-flow-v3.drawio.png
├── evidence/                           # Toàn bộ ảnh chụp minh chứng (Account ID + us-east-1 + giờ)
│   ├── week1/
│   │   ├── 01_aws_sts_identity.png
│   │   ├── 02a_labrole_detail.png
│   │   ├── 02b_labrole_policies.png
│   │   ├── 03_default_vpc_check.png
│   │   ├── 04a_s3_bucket_cli.png
│   │   ├── 04b_s3_bucket_console.png
│   │   ├── 05_learner_lab_budget.png
│   │   └── 06-npm-test-pass.png
│   ├── week2/
│   │   ├── 01_deploy_cli_outputs.png
│   │   ├── 02_component_test_pass.png
│   │   ├── 03_dlq_and_bucket_cli.png
│   │   ├── 04_cfn_stack_resources.png
│   │   ├── 05_sqs_queues_dlq.png
│   │   ├── 06_dynamodb_tables.png
│   │   ├── 07_lambda_functions_rc.png
│   │   ├── 08_apigw_apis.png
│   │   ├── 09_cloudwatch_dashboard.png
│   │   ├── 10a_cleanup_complete.png
│   │   └── 10b_cleanup_verified.png
│   ├── cost-report/                    # Ảnh Cost Explorer theo Service/Tag (Tuần 4)
│   └── cleanup/                        # Minh chứng dọn dẹp tài nguyên cuối kỳ (Tuần 4)
├── src/                                # Mã nguồn Serverless (Node.js ES Modules, nodejs22.x)
│   ├── producer/
│   │   └── index.mjs                   # rlg-producer: validate, TTL, Idempotency-Key & định tuyến High/Low
│   ├── consumer/
│   │   └── index.mjs                   # rlg-consumer-high/low: ESM, Idempotency, Paced Pipelining, SSM forceRefresh
│   ├── mock-api/
│   │   └── index.mjs                   # rlg-mock-api: stateless 5 req/s trên DynamoDB + timingSafeEqual auth
│   └── shared/
│       ├── rate-limiters/
│       │   └── token-bucket.mjs        # Dual-Guard Token Bucket + MLFQ Aging + Circuit Breaker
│       ├── service-registry.mjs        # Danh mục external service & quota (Phase 2)
│       ├── ssm-cache.mjs               # Đọc & cache X-Mock-Api-Key từ SSM (TTL 5m, in-flight dedup)
│       └── metrics.mjs                 # Xuất CloudWatch EMF logs theo từng Priority Class
├── infra/
│   └── template.yaml                   # CloudFormation IaC 1-Stack v3 (41 tài nguyên mặc định)
├── observability/                      # Tài liệu tham chiếu Dashboard & Alarms
├── scripts/
│   ├── week1-setup-foundation.ps1      # Dựng S3 bucket nền tảng & kiểm tra LabRole/VPC (Tuần 1)
│   ├── deploy.sh                       # Scripted build–test–deploy chạy tay qua CLI (zip SHA-256 + CFN)
│   ├── cleanup.sh                      # Xóa toàn bộ CloudFormation Stack cuối phiên
│   └── cleanup-s3-versions.sh          # Xóa toàn bộ S3 Versions & DeleteMarkers khi dọn dẹp cuối kỳ
├── demo/
│   └── demo-script.md                  # Kịch bản video demo <= 10 phút (Tuần 4)
└── tests/
    ├── token-bucket.test.mjs           # 16 Unit Test cục bộ
    ├── week2-component-test.mjs        # Bằng chứng lịch sử Tuần 2 (không gửi x-api-key)
    └── week3-integration-test.mjs      # Integration Test v3 (x-api-key, RequestValidator, aging, DLQ)
```
---
## Hướng dẫn triển khai, kiểm thử & dọn dẹp trên AWS Learner Lab
### 1. Kiểm tra cú pháp & Unit Test cục bộ
```bash
npm run lint:syntax
npm test
```
### 2. Điều kiện tiên quyết (nền tảng dùng lại qua các tuần)
- Vùng mặc định: `export AWS_DEFAULT_REGION="us-east-1"` (tài khoản `381491897911`, dùng sẵn `LabRole`).
- Đã có S3 Bucket `rate-limit-gateway-24110239-us-east-1` (tạo bởi `scripts/week1-setup-foundation.ps1`).
- Đã có SSM Parameter kiểu `SecureString` tại `/rate-limit-gateway/mock-api-key` (không commit giá trị secret vào Git):
  ```bash
  aws ssm put-parameter \
    --name "/rate-limit-gateway/mock-api-key" \
    --type "SecureString" \
    --value "<REPLACE_WITH_YOUR_SECRET>" \
    --overwrite \
    --region us-east-1 --no-cli-pager
  ```
### 3. Triển khai toàn bộ Stack v3 (scripted build–test–deploy qua CLI)
```bash
sed -i 's/\r$//' scripts/*.sh
chmod +x scripts/deploy.sh scripts/cleanup.sh scripts/cleanup-s3-versions.sh
bash scripts/deploy.sh
# Tuỳ chọn:
# ENABLE_ACCESS_LOG=true ALERT_EMAIL="you@example.com" bash scripts/deploy.sh
```
*Lưu ý:* `REQUIRE_API_KEY` mặc định là `true` ở v3. Nếu môi trường Learner Lab chưa cấu hình `CloudWatchRoleArn` ở cấp account cho API Gateway Access Log, hãy giữ `ENABLE_ACCESS_LOG=false`.

### 4. Chạy Integration Test v3 trên AWS thật
```bash
export DISPATCH_URL=$(aws cloudformation describe-stacks --stack-name rate-limited-api-gateway-stack --region us-east-1 --query "Stacks[0].Outputs[?OutputKey=='DispatchEndpointUrl'].OutputValue" --output text)
export MOCK_API_URL=$(aws cloudformation describe-stacks --stack-name rate-limited-api-gateway-stack --region us-east-1 --query "Stacks[0].Outputs[?OutputKey=='MockApiEndpointUrl'].OutputValue" --output text)
export MOCK_API_KEY=$(aws ssm get-parameter --name "/rate-limit-gateway/mock-api-key" --with-decryption --region us-east-1 --query "Parameter.Value" --output text)
export INGRESS_API_KEY_ID=$(aws cloudformation describe-stacks --stack-name rate-limited-api-gateway-stack --region us-east-1 --query "Stacks[0].Outputs[?OutputKey=='IngressApiKeyId'].OutputValue" --output text)
export INGRESS_API_KEY=$(aws apigateway get-api-key --api-key "$INGRESS_API_KEY_ID" --include-value --region us-east-1 --query "value" --output text)

npm run test:week3
# Hoặc thêm --wait-dlq để đợi xác minh message 500 redrive vào DLQ:
# node tests/week3-integration-test.mjs --full-aging --wait-dlq
```
*Lưu ý:* `tests/week2-component-test.mjs` được giữ lại làm **bằng chứng lịch sử Tuần 2** và không gửi header `x-api-key` (nếu chạy trên stack v3 mặc định `REQUIRE_API_KEY=true` sẽ nhận HTTP `403`). Hãy dùng `npm run test:week3` cho stack v3.

### 5. Dọn dẹp tài nguyên cuối phiên (bảo vệ budget `$50`)
```bash
bash scripts/cleanup.sh
```
*Lưu ý:* `cleanup.sh` xóa toàn bộ tài nguyên trong CloudFormation stack (`41` mặc định), giữ lại S3 bucket nền tảng và SSM Parameter để tái triển khai nhanh. Khi dọn dẹp tổng thể cuối kỳ (Tuần 4), vì S3 bucket đã bật **Versioning**, hãy chạy thêm:
```bash
bash scripts/cleanup-s3-versions.sh
```
