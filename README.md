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
| **Nhật ký công việc (Appendix A)** | [`logs/week1.md`](logs/week1.md) (`14.5h`) · [`logs/week2.md`](logs/week2.md) (`15.0h`) — Lũy kế: **`29.5h`** | Hoàn thành |
| **Khai báo sử dụng AI (Appendix B)** | [`AI_USAGE.md`](AI_USAGE.md) | Hoàn thành |
| **Minh chứng thực tế (Screenshots)** | [`evidence/week1/`](evidence/week1/) (`08` ảnh) · [`evidence/week2/`](evidence/week2/) (`11` ảnh) | Hoàn thành |
| **Mã nguồn & Kiểm thử tự động** | [`src/`](src/) · Unit Test `11/11` ([`token-bucket.test.mjs`](tests/token-bucket.test.mjs)) · Component Test `5/5` ([`week2-component-test.mjs`](tests/week2-component-test.mjs)) | Hoàn thành |
| **Hạ tầng IaC & Script tự động hóa** | [`infra/template.yaml`](infra/template.yaml) (`37` tài nguyên triển khai) · [`scripts/deploy.sh`](scripts/deploy.sh) · [`scripts/cleanup.sh`](scripts/cleanup.sh) | Hoàn thành |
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
│   └── final-report/                   # Báo cáo tổng kết cuối kỳ (15–30 trang - Tuần 4)
├── evidence/                           # Toàn bộ ảnh chụp minh chứng (Account ID + us-east-1 + giờ)
│   ├── week1/
│   │   ├── 01_aws_sts_identity.png
│   │   ├── 02a_labrole_detail.png
│   │   ├── 02b_labrole_policies.png
│   │   ├── 03_default_vpc_check.png
│   │   ├── 04a_s3_bucket_cli.png
│   │   ├── 04b_s3_bucket_console.png
│   │   ├── 05_learner_lab_budget.png
│   │   └── 08-npm-test-pass.png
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
│   ├── week3/
│   ├── week4/
│   ├── cost-report/                    # Ảnh Cost Explorer theo Service/Tag (Tuần 4)
│   └── cleanup/                        # Minh chứng dọn dẹp tài nguyên cuối kỳ (Tuần 4)
├── src/                                # Mã nguồn Serverless (Node.js ES Modules, nodejs22.x)
│   ├── producer/
│   │   └── index.mjs                   # rlg-producer: validate, TTL & định tuyến High/Low
│   ├── consumer/
│   │   └── index.mjs                   # rlg-consumer-high/low: ESM, Idempotency, Paced Pipelining
│   ├── mock-api/
│   │   └── index.mjs                   # rlg-mock-api: stateless 5 req/s trên DynamoDB
│   └── shared/
│       ├── rate-limiters/
│       │   └── token-bucket.mjs        # Dual-Guard Token Bucket + MLFQ Aging + Circuit Breaker
│       ├── service-registry.mjs        # Danh mục external service & quota (Phase 2)
│       ├── ssm-cache.mjs               # Đọc & cache X-Mock-Api-Key từ SSM SecureString
│       └── metrics.mjs                 # Xuất CloudWatch EMF logs theo từng Priority Class
├── infra/
│   └── template.yaml                   # CloudFormation IaC 1-Stack (38 định nghĩa, 37 tài nguyên Tuần 2)
├── observability/                      # Tài liệu tham chiếu Dashboard & Alarms (Tuần 3)
├── scripts/
│   ├── week1-setup-foundation.ps1      # Dựng S3 bucket nền tảng & kiểm tra LabRole/VPC (Tuần 1)
│   ├── deploy.sh                       # Build zip (SHA-256) + upload S3 + deploy CloudFormation
│   └── cleanup.sh                      # Xóa toàn bộ CloudFormation Stack cuối phiên
├── demo/
│   └── demo-script.md                  # Kịch bản video demo <= 10 phút (Tuần 4)
└── tests/
    ├── token-bucket.test.mjs           # 11 Unit Test cục bộ
    └── week2-component-test.mjs        # 5 kịch bản Component Test end-to-end trên AWS
```
---
## Hướng dẫn triển khai, kiểm thử & dọn dẹp trên AWS Learner Lab
### 1. Kiểm thử Unit Test cục bộ
```bash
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
### 3. Triển khai toàn bộ Stack (CloudFormation IaC)
```bash
sed -i 's/\r$//' scripts/*.sh
chmod +x scripts/deploy.sh scripts/cleanup.sh
bash scripts/deploy.sh
# (Tuần 3 – bật bắt buộc x-api-key ở API Gateway Ingress):
# REQUIRE_API_KEY=true bash scripts/deploy.sh
```
### 4. Chạy Component Test end-to-end trên AWS thật
```bash
export DISPATCH_URL=$(aws cloudformation describe-stacks --stack-name rate-limited-api-gateway-stack --region us-east-1 --query "Stacks[0].Outputs[?OutputKey=='DispatchEndpointUrl'].OutputValue" --output text)
export MOCK_API_URL=$(aws cloudformation describe-stacks --stack-name rate-limited-api-gateway-stack --region us-east-1 --query "Stacks[0].Outputs[?OutputKey=='MockApiEndpointUrl'].OutputValue" --output text)
export MOCK_API_KEY=$(aws ssm get-parameter --name "/rate-limit-gateway/mock-api-key" --with-decryption --region us-east-1 --query "Parameter.Value" --output text)

node tests/week2-component-test.mjs --full-aging
```
### 5. Dọn dẹp tài nguyên cuối phiên (bảo vệ budget `$50`)
```bash
bash scripts/cleanup.sh
```
*Lưu ý:* `cleanup.sh` xóa toàn bộ `37` tài nguyên trong CloudFormation stack, giữ lại S3 bucket nền tảng và SSM Parameter để tái triển khai nhanh. Khi dọn dẹp tổng thể ở Tuần 4, vì S3 bucket đã bật **Versioning**, cần xóa toàn bộ phiên bản `.zip` cũ theo `VersionId` (không chỉ xóa theo key).
