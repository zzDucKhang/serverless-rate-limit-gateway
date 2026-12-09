limit-gateway/
├── .gitignore
├── package.json
├── README.md                           # Tổng quan kiến trúc, hướng dẫn Deploy & Cleanup
├── AI_USAGE.md                         # Bảng khai báo sử dụng AI chuẩn Appendix B
├── logs/                               # Nhật ký công việc hằng tuần chuẩn Appendix A (>= 8h/tuần)
│   └── week1.md
├── docs/                               # Báo cáo kỹ thuật & sơ đồ kiến trúc
│   ├── diagrams/
│   │   ├── architecture.drawio         # File nguồn sơ đồ kiến trúc Draw.io
│   │   └── architecture.png            # Ảnh sơ đồ kiến trúc xuất từ Draw.io
│   └── week1-report.md                 # Báo cáo kỹ thuật & thiết kế chi tiết Tuần 1
├── evidence/                           # Toàn bộ ảnh chụp minh chứng (Account ID + us-east-1 + giờ)
│   ├── week1/
│   ├── week2/
│   ├── week3/
│   ├── week4/
│   └── cost-report/                    # Ảnh Cost Explorer theo Service/Tag & minh chứng Cleanup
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
├── infra/                              # Infrastructure as Code (CloudFormation / AWS SAM - Tuần 3)
│   └── template.yaml
├── observability/                      # Monitoring as Code (CloudWatch Dashboard & Alarms - Tuần 3)
│   ├── dashboard.json
│   └── alarms.yaml
├── scripts/                            # Script tự động hóa AWS CLI (Setup & Cleanup)
│   ├── week1-setup-foundation.ps1
│   └── cleanup.ps1
└── tests/                              # Unit Test (Tuần 1) & Load Test / Benchmark (Tuần 2 - Tuần 4)
    ├── token-bucket.test.mjs
    └── load-test.mjs