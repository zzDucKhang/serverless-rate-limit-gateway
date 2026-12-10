# AI USAGE DECLARATION – APPENDIX B

- **Course / Class:** Cloud Computing (Đợt 2 – HK1 2026–2027)
- **Project Title:** Calling Rate-Limited External APIs with Priority Queues and Token Bucket (`rate-limited-api-gateway` – Group: Serverless)
- **Student (Name – ID):** Đinh Đức Khang – `24110239`
- **Instructor:** ThS. Huỳnh Xuân Phụng

---

## 1. Chi tiết sử dụng công cụ AI (Cập nhật đến hết Tuần 1)

| Part of the work | AI tool | What you asked / used it for | How you checked and adapted the result |
| :--- | :--- | :--- | :--- |
| **Mục 1 – Ràng buộc AWS Learner Lab** ([`docs/week1/report.md`](docs/week1/report.md)) | Gemini | Tổng hợp các giới hạn tài nguyên của AWS Academy Learner Lab từ *Student Project Guide* và đối chiếu với kiến trúc Serverless. | Đối chiếu trực tiếp với tài khoản Learner Lab `[197937]` (`381491897911`, Region `us-east-1`), tự tính toán phương án phân bổ hạn mức `10 concurrent executions` cho 3 hàm Lambda dự kiến triển khai ở Tuần 2. |
| **Mục 2 – Kiến trúc & Trade-off mạng** ([`docs/week1/report.md`](docs/week1/report.md)) | Gemini | Trao đổi cơ chế kết hợp EventBridge Scheduler với `Reserved Concurrency = 1`, phân tích chi phí NAT Gateway khi gắn Lambda vào VPC và cấu trúc mở rộng Phase 2–3. | Đối chiếu giáo trình *AWS Academy Cloud Foundations* (Modules 5, 6, 8, 9); chủ động bổ sung luồng `Async Wake-up (InvocationType: Event)` từ Producer sang Consumer để giảm độ trễ xử lý; tự tách module trong `src/shared/`. |
| **Mục 3 – Sơ đồ Hệ thống & Tuần tự v1** ([`architecture-v1.drawio`](docs/week1/architecture-v1.drawio), [`sequence-flow-v1.drawio.xml`](docs/week1/sequence-flow-v1.drawio.xml)) | **No AI used** | Không sử dụng AI để tạo hay xuất sơ đồ. | Sinh viên tự nghiên cứu chuyên sâu trong 8.0 giờ và tự vẽ hoàn chỉnh cả 2 sơ đồ (`System Architecture` và `Sequence Diagram`) trên Draw.io bằng bộ icon AWS chính thức, bao gồm luồng ưu tiên, `Async Wake-up`, `Fallback Sweep` và xử lý lỗi `429/5xx` với `DLQ`. |
| **Mục 4 – Đặc tả API & Thuật toán Token Bucket** ([`src/`](src/), [`tests/token-bucket.test.mjs`](tests/token-bucket.test.mjs)) | Gemini | Gợi ý cấu trúc JSON envelope cho SQS message, công thức nạp token theo mili-giây và biểu thức `ConditionExpression` chống tranh chấp đồng thời trên DynamoDB. | Tự kiểm chứng toán học công thức nạp token (`5 req/s`), viết lại khung handler Node.js (`producer`, `consumer`, `mock-api`) và tự triển khai 6 test cases kiểm tra biên (`npm test` pass 6/6); hiểu rõ từng dòng code. |
| **Mục 5 – Script Hạ tầng Nền tảng** ([`scripts/week1-setup-foundation.ps1`](scripts/week1-setup-foundation.ps1)) | Gemini | Gợi ý khung lệnh AWS CLI PowerShell để kiểm tra `LabRole`, Default VPC và tạo S3 Bucket kèm Block Public Access và Tags. | Trực tiếp chạy script trên máy cá nhân và tài khoản AWS Learner Lab `381491897911`, xác minh kết quả trên AWS Console và lưu 8 ảnh minh chứng gốc vào [`evidence/week1/`](evidence/week1/). |

---

## 2. Tổng hợp đóng góp thành viên (Team Contribution)

| Student | Main responsibilities | Total hours (4 weeks) | Signature |
| :--- | :--- | :---: | :--- |
| **Student 1:** Đinh Đức Khang (`24110239`) | Thực hiện toàn bộ dự án (nhóm 01 thành viên): Nghiên cứu dịch vụ & giới hạn Learner Lab, thiết kế kiến trúc & vẽ sơ đồ Draw.io, lập trình Serverless Backend (Node.js), cấu hình hạ tầng AWS (`us-east-1`), kiểm thử, giám sát và viết báo cáo. | **14.5h** *(Tính đến hết Tuần 1; tiếp tục cập nhật Tuần 2–4)* | *Đinh Đức Khang* |
| **Student 2:** *Không có (Nhóm 01 sinh viên)* | — | — | — |

---