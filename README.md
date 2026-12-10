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
| **Nhật ký công việc (Appendix A)** | [`logs/week1.md`](logs/week1.md) (`14.5 giờ` đã xác nhận) | Hoàn thành |
| **Khai báo sử dụng AI (Appendix B)** | [`AI_USAGE.md`](AI_USAGE.md) | Hoàn thành |
| **Minh chứng thực tế Tuần 1** | [`evidence/week1/`](evidence/week1/) (08 ảnh chụp màn hình gốc) | Hoàn thành |
| **Mã nguồn & Unit Test cục bộ** | [`src/`](src/) · [`tests/token-bucket.test.mjs`](tests/token-bucket.test.mjs) (`npm test` pass `6/6`) | Hoàn thành |
| **Script hạ tầng nền tảng** | [`scripts/week1-setup-foundation.ps1`](scripts/week1-setup-foundation.ps1) | Hoàn thành |

---

## Cấu trúc thư mục kho mã nguồn

```text
limit-gateway/
├── .gitignore
├── package.json
├── README.md                           # Tổng quan dự án & điều hướng hồ sơ
├── AI_USAGE.md                         # Bảng khai báo sử dụng AI chuẩn Appendix B
├── logs/                               # Nhật ký công việc hằng tuần chuẩn Appendix A (>= 8h/tuần)
│   └── week1.md
├── docs/                               # Báo cáo kỹ thuật & sơ đồ kiến trúc
│   ├── week1/
│   │   ├── architecture-v1.drawio.xml  # File nguồn sơ đồ kiến trúc Draw.io
│   │   ├── sequence-flow-v1.drawio.xml # File nguồn sơ đồ tuần tự Draw.io
│   │   ├── images/
│   │   │   ├── architecture-v1.drawio.png
│   │   │   └── sequence-flow-v1.drawio.png
│   │   ├── report.md                   # Báo cáo kỹ thuật & thiết kế chi tiết Tuần 1
│   │   └── tasks.md                    # Bảng phân rã công việc & Checklist Tuần 1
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
│   ├── week3/
│   ├── week4/
│   ├── cost-report/                    # Ảnh Cost Explorer theo Service/Tag (Tuần 4)
│   └── cleanup/                        # Minh chứng dọn dẹp tài nguyên cuối kỳ (Tuần 4)
├── src/                                # Mã nguồn ứng dụng Serverless (Node.js ES Modules)
│   ├── producer/
│   │   └── index.mjs                   # Lambda Producer: định tuyến theo X-Priority & X-Target-Service
│   ├── consumer/
│   │   └── index.mjs                   # Lambda Consumer: poll High trước Low + gọi Rate Limiter
│   ├── mock-api/
│   │   └── index.mjs                   # Lambda Mock Third-Party API (5 req/s)
│   └── shared/
│       ├── rate-limiters/
│       │   └── token-bucket.mjs        # Thuật toán Token Bucket + DynamoDB Optimistic Locking
│       ├── service-registry.mjs        # Cấu hình quota theo từng external service (mở rộng Phase 2)
│       └── metrics.mjs                 # Gửi Custom Metrics (SuccessRate, Latency) lên CloudWatch
├── infra/                              # Infrastructure as Code (CloudFormation / AWS SAM - Tuần 2–3)
├── observability/                      # Monitoring as Code (CloudWatch Dashboard & Alarms - Tuần 3)
├── scripts/                            # Script tự động hóa AWS CLI (Setup & Cleanup)
│   └── week1-setup-foundation.ps1
├── demo/                               # Kịch bản video demo <= 10 phút (Tuần 4)
│   └── demo-script.md
└── tests/                              # Unit Test (Tuần 1) & Load Test / Benchmark (Tuần 2–4)
    └── token-bucket.test.mjs
```

---

## Kiểm thử nhanh ở môi trường cục bộ

```bash
npm test
```