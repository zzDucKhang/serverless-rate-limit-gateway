# WEEKLY WORKLOG – WEEK 1 (APPENDIX A)

---

## I. THÔNG TIN CHUNG
- **Week:** 1 *(Đợt 2 – HK1 2026–2027)*
- **Project:** Calling Rate-Limited External APIs with Priority Queues and Token Bucket (Group: Serverless)
- **Instructor:** ThS. Huỳnh Xuân Phụng
- **Student:** Đinh Đức Khang – MSSV: `24110239`
- **Role:** Cloud Architect, Serverless Backend Developer & AWS Infrastructure Setup
- **Sản phẩm dự kiến toàn khóa (Phase 1):**
  - **Gateway Ingestion:** Amazon API Gateway + AWS Lambda Producer phân loại request theo độ ưu tiên (`high` / `low`).
  - **Priority Queues:** 2 hàng đợi Amazon SQS (`high-priority-queue` và `low-priority-queue`) kèm Dead Letter Queues (DLQ).
  - **Throttled Consumer & Token Bucket:** AWS Lambda Consumer cấu hình `Reserved Concurrency = 1`, kết hợp bảng Amazon DynamoDB lưu trạng thái Token Bucket đảm bảo tốc độ gọi API đích không vượt quá **5 req/s**.
  - **Target Mock API & Observability:** Mock Third-Party API giới hạn 5 req/s; giám sát `SuccessRate` và `EndToEndLatency` qua Amazon CloudWatch Dashboard.

---

## II. BẢNG NHẬT KÝ CÔNG VIỆC CHI TIẾT TUẦN 1 (APPENDIX A)


| Date | Task performed | Hours | AWS services / resources | Evidence (link / file) | Problems & how solved |
| :--- | :--- | :---: | :--- | :--- | :--- |
| `06/12/2026` | Nghiên cứu dịch vụ Serverless (API Gateway, SQS, Lambda, DynamoDB, CloudWatch) và đối chiếu các giới hạn AWS Learner Lab (`us-east-1`, `LabRole`, trần 10 Lambda concurrent executions). | 2.5 | IAM (`LabRole`), Lambda, SQS, DynamoDB | [`docs/week1/report.md`](../docs/week1/report.md), [`docs/week1/tasks.md`](../docs/week1/tasks.md) | Nhầm lẫn giữa khái niệm VPC Internet Gateway và API Gateway Layer 7 $\rightarrow$ Đối chiếu Module 5 & 6 giáo trình AWS Cloud Foundations, quyết định chạy Lambda ở chế độ mặc định (không gắn VPC) để tránh phát sinh phí NAT Gateway. |
| `07/12/2026` | Thiết kế kiến trúc tổng thể, luồng Priority Polling (`High` trước `Low`), DLQ và vẽ sơ đồ kiến trúc v1 bằng Draw.io. | 2.5 | API Gateway, SQS + DLQ, EventBridge, Lambda | [`docs/week1/architecture-v1.drawio`](../docs/week1/architecture-v1.drawio), [`docs/week1/images/architecture-v1.png`](../docs/week1/images/architecture-v1.png) | Nếu gắn SQS Event Source Mapping trực tiếp cho cả 2 queue vào 1 Lambda sẽ mất tính ưu tiên tuyệt đối $\rightarrow$ Chuyển sang dùng EventBridge Scheduler đánh thức định kỳ và Consumer tự lặp rút tin với `Reserved Concurrency = 1`. |
| `08/12/2026` | Đặc tả API Contract (`X-Priority`, `X-Target-Service`), thiết kế bảng DynamoDB Token Bucket và viết mã nguồn khung Node.js + Unit Test. | 3.0 | DynamoDB (On-Demand), CloudWatch Metrics | [`src/`](../src/), [`tests/token-bucket.test.mjs`](../tests/token-bucket.test.mjs), `evidence/week1/06_local_unit_test.png` | Nguy cơ tranh chấp đọc/ghi token khi mở rộng consumer $\rightarrow$ Thiết kế cơ chế Optimistic Locking bằng `ConditionExpression` trên `last_refill_ms` và tách `service-registry.mjs` phục vụ mở rộng Phase 2. |
| `09/12/2026` | Đăng nhập `AWS Academy Learner Lab [197937]` (`us-east-1`), xác minh `LabRole`, khảo sát Default VPC, tạo S3 Bucket nền tảng, bật Block Public Access, gắn Tag chuẩn và chụp ảnh minh chứng. | 3.0 | AWS STS, IAM, Amazon VPC, Amazon S3, Billing | [`scripts/week1-setup-foundation.ps1`](../scripts/week1-setup-foundation.ps1), `evidence/week1/01_aws_sts_identity.png`, `02_labrole_policies.png`, `03_default_vpc_check.png`, `04_s3_bucket_tags.png`, `05_learner_lab_budget.png` | Không được phép tạo IAM Role mới trong Learner Lab $\rightarrow$ Sử dụng ARN của `LabRole` có sẵn và gắn đủ 2 tag `Project` & `Owner` cho S3 Bucket. |
| **Total** | | **11.0** | | | **Đạt yêu cầu ($\ge 8.0$ giờ/tuần)** |

---

## III. TUÂN THỦ QUY ĐỊNH AWS LEARNER LAB & MINH BẠCH AI
- **Region cố định:** `us-east-1` (N. Virginia).
- **Quyền IAM:** Chỉ sử dụng `LabRole` có sẵn; không tạo IAM User/Role mới.
- **Thẻ tài nguyên (Tagging):** Toàn bộ tài nguyên đã tạo (S3 Bucket) đều được gắn 2 thẻ bắt buộc:
  - `Project`: `rate-limited-api-gateway`
  - `Owner`: `24110239-DinhDucKhang`
- **Quản lý chi phí & Dọn dẹp:** Không khởi tạo EC2 hay NAT Gateway; tuân thủ trần $\le 10$ concurrent Lambda executions; kiểm tra và dọn dẹp tài nguyên phát sinh chi phí sau mỗi phiên làm việc.
- **Khai báo hỗ trợ AI:** Toàn bộ nội dung tham khảo từ AI đều được ghi nhận chi tiết tại [`AI_USAGE.md`](../AI_USAGE.md).