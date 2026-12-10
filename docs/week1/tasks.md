# WEEK 1 – TASK BREAKDOWN & CHECKLIST

- **Dự án:** Calling Rate-Limited External APIs with Priority Queues and Token Bucket (`rate-limited-api-gateway`)
- **Sinh viên thực hiện:** Đinh Đức Khang – MSSV: `24110239`
- **Mục tiêu Tuần 1:** Nghiên cứu dịch vụ Serverless, thiết kế kiến trúc & vẽ sơ đồ v1 (System Architecture & Sequence Diagram), đặc tả API/DynamoDB, dựng hạ tầng nền tảng trên AWS Learner Lab (`us-east-1`) và gắn Tag chuẩn.

---

## 1. Bảng phân rã công việc chi tiết (khớp với `logs/week1.md`)

| Mã Task | Nhóm công việc | Đầu việc cụ thể | Sản phẩm đầu ra (Deliverable) | Thời lượng | Trạng thái |
| :--- | :--- | :--- | :--- | :---: | :---: |
| **W1-T1** | Nghiên cứu & Phân tích | Nghiên cứu API Gateway, SQS, Lambda (`Reserved Concurrency`), DynamoDB, CloudWatch và các giới hạn AWS Learner Lab (`us-east-1`, `LabRole`, trần 10 concurrent Lambda). | Mục 1 & 2 của [`docs/week1/report.md`](report.md) | 2.5h | [x] |
| **W1-T2** | Thiết kế Kiến trúc | Nghiên cứu chuyên sâu luồng ingest `POST /v1/dispatch`, phân tách 2 queue SQS (`High`/`Low` + DLQ), cơ chế `Async Wake-up` kết hợp `EventBridge Fallback Sweep` + Consumer (`Reserved Concurrency = 1`) và tự vẽ sơ đồ kiến trúc v1 + Sequence Diagram trên Draw.io. | [`docs/week1/architecture-v1.drawio.xml`](architecture-v1.drawio.xml), [`docs/week1/sequence-flow-v1.drawio.xml`](sequence-flow-v1.drawio.xml), [`docs/week1/images/architecture-v1.drawio.png`](images/architecture-v1.drawio.png), [`docs/week1/images/sequence-flow-v1.drawio.png`](images/sequence-flow-v1.drawio.png) | 8.0h | [x] |
| **W1-T3** | Đặc tả & Mã khung | Chốt API Contract (`X-Priority`, `X-Target-Service`), thiết kế schema DynamoDB Token Bucket (5 req/s, Optimistic Locking), dựng cấu trúc repo và viết 6 Unit Test local. | [`src/`](../../src/), [`tests/token-bucket.test.mjs`](../../tests/token-bucket.test.mjs), [`evidence/week1/06_local_unit_test.png`](../../evidence/week1/06_local_unit_test.png) | 3.0h | [x] |
| **W1-T4** | Hạ tầng nền tảng AWS | Đăng nhập Learner Lab (`us-east-1`), kiểm tra `LabRole` & Default VPC, tạo S3 Bucket `rate-limit-gateway-24110239-us-east-1`, bật Block Public Access, gắn tag `Project` & `Owner`, chụp minh chứng. | [`scripts/week1-setup-foundation.ps1`](../../scripts/week1-setup-foundation.ps1), [`evidence/week1/01_aws_sts_identity.png`](../../evidence/week1/01_aws_sts_identity.png), [`02a_labrole_detail.png`](../../evidence/week1/02a_labrole_detail.png), [`02b_labrole_policies.png`](../../evidence/week1/02b_labrole_policies.png), [`03_default_vpc_check.png`](../../evidence/week1/03_default_vpc_check.png), [`04a_s3_bucket_cli.png`](../../evidence/week1/04a_s3_bucket_cli.png), [`04b_s3_bucket_console.png`](../../evidence/week1/04b_s3_bucket_console.png), [`05_learner_lab_budget.png`](../../evidence/week1/05_learner_lab_budget.png) | 1.0h | [x] |
| **Tổng** | | | | **14.5h** | **[x]** |

---

## 2. Checklist nghiệm thu cuối Tuần 1 (Theo Evaluation Rubric)

- [x] **Phạm vi & Vùng triển khai:** Toàn bộ thao tác thực hiện tại `us-east-1`, sử dụng `LabRole`, không tạo IAM User/Role mới.
- [x] **Tagging chuẩn:** S3 Bucket (và mọi tài nguyên tạo mới) đã gắn đủ 2 thẻ `Project=rate-limited-api-gateway` và `Owner=24110239-DinhDucKhang`.
- [x] **Tính đồng bộ sơ đồ:** Cả 2 sơ đồ `architecture-v1.drawio.png` và `sequence-flow-v1.drawio.jpg` do sinh viên tự vẽ trên Draw.io khớp 100% với mô tả trong `docs/week1/report.md` (phân tách rõ thành phần đã triển khai Tuần 1 và thành phần dự kiến Tuần 2–3).
- [x] **Chất lượng bằng chứng (`evidence/week1/`):** Đã kiểm tra toàn bộ 8 ảnh chụp trong `evidence/week1/` hiển thị đầy đủ Account ID (`381491897911`), Region (`us-east-1`), ngày/giờ, nguyên bản không cắt xén hay chỉnh sửa.
- [x] **Bảo mật Git & Chi phí:** File `.gitignore` hoạt động đúng (không lọt `.env`, credentials, file `.zip`); kiểm tra Credit Learner Lab và không để tài nguyên chạy ngầm cuối phiên.
- [x] **Hồ sơ quản lý:** Hoàn thiện đủ `logs/week1.md` (`14.5 giờ` $\ge 8.0\text{ giờ}$) và khai báo trung thực các phần dùng AI trong `AI_USAGE.md`.