# BÁO CÁO KỸ THUẬT VÀ KẾT QUẢ TRIỂN KHAI – TUẦN 2

## HỆ THỐNG GATEWAY ĐIỀU TIẾT GỌI API BÊN THỨ BA VỚI HÀNG ĐỢI ƯU TIÊN VÀ TOKEN BUCKET (`rate-limited-api-gateway`)

- **Môn học:** Điện toán đám mây (Cloud Computing – Đợt 2, HK1 2026–2027)
- **Nhóm đề tài:** Serverless (Số lượng: 01 thành viên)
- **Sinh viên thực hiện:** Đinh Đức Khang – MSSV: `24110239`
- **Giảng viên hướng dẫn (GVHD):** TS. Huỳnh Xuân Phụng

### Tóm tắt báo cáo công việc Tuần 2

| Hạng mục | Nội dung chi tiết |
| :--- | :--- |
| **Nhiệm vụ Tuần 2** | Rà soát & tái thiết kế kiến trúc lên **v2.1 (PA4 Hardened)** theo *AWS Academy Cloud Developing (Modules 2, 3, 5, 6, 7, 10, 13)* và thuật toán lập lịch CPU (MLFQ), nâng cấp mã nguồn lõi, đóng gói hạ tầng bằng CloudFormation IaC, triển khai thực tế trên AWS Learner Lab, thực thi Component Test và dọn dẹp tài nguyên cuối phiên. |
| **Thời gian thực hiện** | Từ ngày `15/12/2026` đến ngày `17/12/2026` (Tổng thời lượng: **15.0 giờ** ≥ 8.0 giờ/tuần; lũy kế 2 tuần: **29.5 giờ**). |
| **Môi trường AWS** | AWS Academy Learner Lab `[197937]` — Account ID: `381491897911` — Region: `us-east-1` — Role: `LabRole`. |
| **Trạng thái Tuần 2** | **Hoàn thành** (Triển khai thành công 1-Stack CloudFormation gồm **37 tài nguyên** trên nền S3 bucket và SSM parameter có sẵn, pass `11/11` Unit Test, pass `5/5` kịch bản Component Test `--full-aging`, có dữ liệu thật trên CloudWatch Dashboard và đã dọn sạch stack cuối phiên; chi phí `$0 / $50`). |
| **Mã nguồn dự án** | [https://github.com/zzDucKhang/serverless-rate-limit-gateway](https://github.com/zzDucKhang/serverless-rate-limit-gateway) |

---

> **Phạm vi báo cáo Tuần 2:** Trọng tâm Tuần 2 là hiện thực hóa toàn bộ các thành phần lõi của hệ thống trên môi trường AWS thật (`us-east-1`) và kiểm chứng từng thành phần (Component Testing). Quá trình rà soát thiết kế Tuần 1 (v1) đối chiếu với giáo trình *AWS Academy Cloud Developing* và phân tích bài toán lập lịch hàng đợi phân tán đã giúp phát hiện và khắc phục các lỗ hổng về mô hình kích hoạt Lambda, hiện tượng bỏ đói (starvation) của hàng đợi ưu tiên cứng, trượt cửa sổ thời gian cuối giây và tính có trạng thái (stateful) của Mock API. Toàn bộ hạ tầng ứng dụng Tuần 2 được triển khai bằng CloudFormation (`infra/template.yaml`) trên nền S3 bucket và SSM parameter đã chuẩn bị sẵn, cùng bộ 11 ảnh minh chứng tại `evidence/week2/`. Các hạng mục bật bắt buộc `x-api-key` ở tầng Ingress, đăng ký nhận cảnh báo email qua Amazon SNS và siết bảo mật/giám sát chuyên sâu sẽ hoàn thiện ở **Tuần 3**.

- **Bảng phân rã công việc Tuần 2:** [docs/week2/tasks.md](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/docs/week2/tasks.md)
- **Nhật ký công việc Tuần 2 (Appendix A):** [logs/week2.md](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/logs/week2.md)
- **Khai báo sử dụng AI (Appendix B):** [AI_USAGE.md](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/AI_USAGE.md)

---

## 1. RÀ SOÁT LỖ HỔNG KIẾN TRÚC TUẦN 1 & TÁI THIẾT KẾ LÊN v2.1 (PA4 HARDENED)

### 1.1. Các lỗ hổng và sai sót kỹ thuật phát hiện từ bản Tuần 1 (v1)

Khi đối chiếu thiết kế và mã khung Tuần 1 (`architecture-v1`) với các thực hành tốt nhất trong giáo trình *AWS Academy Cloud Developing – Module 7 (Developing Event-Driven Serverless Solutions)* và đặc tính vận hành phân tán trên AWS, hệ thống v1 bộc lộ **5 điểm yếu cốt lõi**:

1. **Vi phạm nguyên tắc thiết kế Serverless – gọi chéo Lambda và tự viết vòng lặp poll thủ công (Modules 7 & 10):**
   - Trong v1, `Lambda Producer` vừa đẩy tin vào SQS vừa phát lệnh gọi bất đồng bộ `Async Wake-up (InvocationType: Event)` sang `Lambda Consumer`, đồng thời chạy thêm `EventBridge Scheduler (1 min)` để 1 Consumer duy nhất (`RC = 1`) tự lặp `ReceiveMessage`/`DeleteMessage`.
   - Giáo trình *Module 7 (Best practices for writing code)* khuyến nghị rõ: **"Don't call one function from another"** (không gọi trực tiếp một hàm Lambda từ một hàm Lambda khác) mà cần tách rời qua nguồn sự kiện trung gian. Với Amazon SQS, mô hình chuẩn của AWS là **Pull (Polling) bằng Event Source Mapping (ESM)** để dịch vụ Lambda tự động rút tin theo batch, không phát sinh phí Lambda compute khi hàng đợi rỗng (nhưng vẫn tính vào request quota của SQS; Long Polling `10s` giúp giảm đáng kể số lượt gọi SQS API) đồng thời hỗ trợ trả về từng tin lỗi (`ReportBatchItemFailures`).
2. **Lỗ hổng bỏ đói (Starvation) của thuật toán ưu tiên cứng:**
   - Ở v1, Consumer chỉ đọc `low-priority-queue` khi `high-priority-queue` rỗng hoàn toàn. Khi lưu lượng `HIGH` duy trì liên tục ≥ 5 req/s, nhóm bản tin `LOW` sẽ bị treo vô thời hạn (starvation).
3. **Lỗ hổng vượt ngưỡng `5 req/s` ở ranh giới giây & tranh chấp đồng thời trên DynamoDB:**
   - Token Bucket thuần ở v1 cho phép xả burst 5 request ở cuối giây T; độ trễ mạng 100–150 ms có thể đẩy 1–2 request sang giây T+1 và cộng dồn với lượt burst mới, làm API đích trả lỗi `429 Too Many Requests`.
   - Lệnh đọc `GetCommand` ở v1 dùng *Eventually Consistent Read* và khóa lạc quan theo `last_refill_ms` (có nguy cơ trùng dấu thời gian mili-giây khi có nhiều consumer hoạt động đồng thời).
4. **Vi phạm tính không trạng thái (Stateless) & không tái sử dụng môi trường thực thi (Module 7):**
   - Hàm `mock-api` ở v1 lưu biến đếm `windowStartSec`, `countInWindow` trong bộ nhớ RAM của container Lambda, vi phạm nguyên tắc **"Treat functions as stateless"** (sai lệch ngay khi Lambda mở 2 container song song hoặc cold start).
   - Các handler ở v1 khởi tạo mới AWS SDK client bên trong mỗi lần gọi hàm thay vì khởi tạo ngoài handler để **"Reuse the temporary runtime environment"**.
5. **Thiếu cơ chế chống trùng lặp (Idempotency), phân loại lỗi & bảo mật/giám sát tối ưu:**
   - SQS Standard có đặc tính giao tin *at-least-once* (*Module 10*), trong khi v1 chưa có bảng Idempotency, chưa có TTL hết hạn bản tin, chưa phân biệt lỗi dữ liệu `4xx` (không nên retry) với lỗi tạm thời `429/5xx` (cần backoff + Circuit Breaker), `maxReceiveCount = 3` dễ đẩy nhầm tin sang DLQ, chưa mã hóa hàng đợi SQS/lưu bí mật trên SSM và gọi đồng bộ `PutMetricData` làm tăng độ trễ và chi phí API.

### 1.2. Bảng đối chiếu nâng cấp toàn diện từ v1 sang v2.1 (PA4 Hardened)

| Thành phần / Cơ chế | Phiên bản Tuần 1 (v1) | Phiên bản Tuần 2 (v2.1 – PA4 Hardened) | Lợi ích kỹ thuật & Tuân thủ |
| :--- | :--- | :--- | :--- |
| **Kích hoạt Consumer** | `Producer` gọi `Async Wake-up` sang 1 `Consumer (RC=1)` + `EventBridge (1 min)` tự lặp `ReceiveMessage` | Loại bỏ `Async Wake-up` & `EventBridge`; tách 2 hàm **`rlg-consumer-high`** & **`rlg-consumer-low`** gắn **SQS Event Source Mapping** (`BatchSize=5`, `MaximumConcurrency=2`, `ReportBatchItemFailures`) | Đúng chuẩn Pull model & không gọi chéo Lambda (*Module 7*); cô lập lỗi từng tin trong batch (tránh phí state transition như Step Functions cho vòng chờ token) |
| **Cổng API Ingress vs Mock** | Chưa tách rõ REST/HTTP API và ngưỡng Ingress/Egress | **`rlg-ingress-gateway-api`** (**REST API**, throttling Ingress `20 rps`, Usage Plan/API Key) & **`rlg-mock-third-party-api`** (**HTTP API**); vẫn giữ `rlg-producer` để validate/gắn TTL thay vì tích hợp trực tiếp `SQS-SendMessage` | Đúng khuyến nghị *Module 6*: REST API cho kiểm soát nâng cao/Usage Plan, HTTP API nhẹ & rẻ hơn tới ~70% cho proxy thuần; tách rõ giới hạn Ingress (`20 rps`) và Egress (`5 req/s`) |
| **Điều phối ưu tiên** | Strict Priority (`Low` chỉ chạy khi `High` rỗng) | **Priority Scheduling with Aging** (lấy cảm hứng từ **MLFQ**): 3 lớp `HIGH`, `AGED_LOW` (≥ 15s, đảm bảo `1 slot/s` khi High bận, xả toàn băng thông khi High rảnh), `NORMAL_LOW` (nhường khi High bận `< 1100ms`, giữ `RESERVE_HEADROOM ≥ 2` token) | Giữ ưu tiên rõ rệt cho `HIGH` đồng thời giảm thiểu nguy cơ starvation cho `LOW` trong điều kiện tải bão hòa |
| **Điều tiết tốc độ** | Token Bucket đơn giản, Eventually Consistent Read, khóa `last_refill_ms` | **Dual-Guard Token Bucket**: Token Bucket (`5/s`) + Fixed Window (`window_used < 5`) + **Guard Band cuối giây (`850ms`)**; `ConsistentRead: true` + Optimistic Locking theo **`version`** | Chặn burst tràn ranh giới giây và tranh chấp đa consumer; ghi nhận không có lỗi `429` do Gateway phát sinh trong kịch bản Test 3 |
| **Độ tin cậy & Xử lý lỗi** | Chưa có Idempotency, TTL, Circuit Breaker; `maxReceive=3`; chưa tách `4xx`/`5xx` | Bảng **`gateway-idempotency`** (`IN_FLIGHT` → `COMPLETED`/`DROPPED_4xx`, TTL 24h, thu hồi lock treo `60s`); `expiresAtMs` (`600s`); **Circuit Breaker** (`blocked_until_ms`); `4xx` xóa ngay, `429/5xx` nhả lock + backoff tuyến tính có trần (`5–32s`) + jitter; `Vis=180s`, `maxReceive`: High=`5`/Low=`10`; Paced Pipelining + `SAFETY_MARGIN_MS=8s` | Phù hợp đặc tính *at-least-once* của SQS Standard (*Module 10*, ưu tiên thông lượng hơn FIFO và không cần stream kiểu Kinesis) và quy tắc xử lý `4xx`/`5xx` (*Module 2*) |
| **Mock Third-Party API** | Lưu bộ đếm `countInWindow` trong RAM (stateful), không xác thực | **`rlg-mock-api`** hoàn toàn **stateless** dùng bảng DynamoDB **`mock-api-rate-window`** (`ADD req_count :one` nguyên tử theo `second_epoch`, TTL `300s`), xác thực `X-Mock-Api-Key` (`401`) | Đúng chuẩn stateless (*Module 7*); kiểm chứng chính xác trần cứng `5 req/s` ngay cả khi có nhiều container |
| **Quỹ Concurrency (≤ 10)** | Dự kiến `Consumer=1`, `Mock=1`, `Producer=8` (không khớp ngưỡng tối thiểu `2` của SQS ESM) | Quy hoạch chuẩn **`4 + 2 + 2 + 2 = 10`**: `rlg-producer (4)`, `rlg-consumer-high (2)`, `rlg-consumer-low (2)`, `rlg-mock-api (2)` | Khớp đồng thời giới hạn ≤ 10 Learner Lab và `MaximumConcurrency ≥ 2` của SQS ESM (tránh chi phí nền ALB/EC2 như ECS Fargate) |
| **Bảo mật, Giám sát & IaC** | Script PowerShell nền tảng; gọi `PutMetricData`; chưa mã hóa SQS/SSM | **1-Stack CloudFormation (`infra/template.yaml`, 37 tài nguyên triển khai)** + `deploy.sh` (băm SHA-256) + `cleanup.sh`; SQS **SSE-SQS**, S3 **Versioning + SSE-S3**, **SSM SecureString** + cache; **CloudWatch EMF**, **X-Ray Active Tracing**, Log `7 ngày`, Dashboard 5 widget, 3 Alarms, SNS | Tái lập nhanh tầng ứng dụng từ template trên Git, tuân thủ ràng buộc Learner Lab và tối ưu chi phí (Rubric tiêu chí 3, 4, 5, 6) |

### 1.3. Quy hoạch phân bổ 10 Reserved Concurrency của AWS Learner Lab

Vì AWS SQS Event Source Mapping yêu cầu `ScalingConfig.MaximumConcurrency >= 2`, phương án `Consumer = 1` ở Tuần 1 không thể áp dụng trực tiếp khi chuyển sang ESM. Do đó, tổng quỹ `10` concurrent executions của Learner Lab được phân bổ cố định như sau:

| Hàm AWS Lambda | Reserved Concurrency | Timeout / RAM | Vai trò & Lý do phân bổ |
| :--- | :---: | :---: | :--- |
| **`rlg-producer`** | **4** | `10s` / `256 MB` | Xử lý nhanh (`~35 ms` khi warm) cho lưu lượng HTTP Ingress (bảo vệ thêm bởi API Gateway Throttling `20 rps`, burst `40`). |
| **`rlg-consumer-high`** | **2** | `30s` / `256 MB` | Khớp đúng `ESM MaximumConcurrency = 2`, `BatchSize = 5`; không vượt giới hạn và đủ duy trì nhịp gọi tối đa `5 req/s`. |
| **`rlg-consumer-low`** | **2** | `30s` / `256 MB` | Tách biệt hoàn toàn vùng thực thi với luồng `HIGH`, khớp `ESM MaximumConcurrency = 2`, `BatchSize = 5`. |
| **`rlg-mock-api`** | **2** | `10s` / `256 MB` | Stateless hoàn toàn; xử lý `ADD` DynamoDB trong vài chục mili-giây nên `RC = 2` đáp ứng dư ngưỡng `5 req/s` với độ trễ upstream thấp (`delayMs = 0`). |
| **Tổng cộng** | **10** | — | **Đúng trần ≤ 10 concurrent executions theo quy định AWS Learner Lab.** |

---

## 2. SƠ ĐỒ KIẾN TRÚC HỆ THỐNG VÀ LUỒNG XỬ LÝ v2

> **Tệp thiết kế sơ đồ v2:** Bộ sơ đồ kiến trúc và tuần tự v2 được cập nhật đồng bộ với mã nguồn `src/` và hạ tầng `infra/template.yaml`. Tệp nguồn lưu tại [docs/week2/architecture-v2.drawio.xml](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/docs/week2/architecture-v2.drawio.xml) và [docs/week2/sequence-flow-v2.drawio.xml](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/docs/week2/sequence-flow-v2.drawio.xml); ảnh xuất lưu tại [docs/week2/images/architecture-v2.drawio.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/docs/week2/images/architecture-v2.drawio.png) và [docs/week2/images/sequence-flow-v2.drawio.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/docs/week2/images/sequence-flow-v2.drawio.png).

### 2.1. Sơ đồ kiến trúc tổng thể v2 (System Architecture Diagram)

*Sơ đồ kiến trúc hệ thống v2 — Xem trực tuyến tại: [architecture-v2.drawio.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/docs/week2/images/architecture-v2.drawio.png)*

### 2.2. Sơ đồ tuần tự luồng xử lý v2 (Sequence Flow Diagram)

*Sơ đồ tuần tự luồng xử lý v2 — Xem trực tuyến tại: [sequence-flow-v2.drawio.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/docs/week2/images/sequence-flow-v2.drawio.png)*

---

## 3. ĐẶC TẢ KỸ THUẬT: THUẬT TOÁN ĐIỀU PHỐI & MÔ HÌNH DỮ LIỆU v2.1

### 3.1. Chuẩn hóa API Contract & SQS Envelope v2

- **Endpoint Ingress:** `POST /prod/v1/dispatch` (Amazon API Gateway REST API `rlg-ingress-gateway-api`, `ThrottlingRateLimit = 20`, `BurstLimit = 40`).
- **Kiểm tra đầu vào tại `rlg-producer`:** Bắt buộc `X-Priority` thuộc `high | low` (mặc định `low`), `X-Target-Service` tồn tại trong `service-registry.mjs` (`default-mock-api`), JSON body phải là object hợp lệ (hỗ trợ cả `isBase64Encoded`), và tổng kích thước gói tin serialized không vượt giới hạn `256 KB` của SQS — vi phạm trả ngay HTTP `400 Bad Request`.
- **Cơ chế TTL bản tin:** Mỗi bản tin đẩy vào SQS được gắn thêm `enqueuedAtMs` và `expiresAtMs = enqueuedAtMs + ttlSeconds * 1000` (mặc định `600s`). Nếu bản tin hết hạn trước khi tới lượt gọi upstream, Consumer tự động bỏ qua và ghi nhận `ExpiredCount`.

### 3.2. Mô hình 3 bảng Amazon DynamoDB (`PAY_PER_REQUEST` – On-Demand)

| Tên bảng DynamoDB | Partition Key | TTL | Vai trò & Thuộc tính chính |
| :--- | :--- | :---: | :--- |
| **`rate-limit-token-bucket`** | `service_id` (`S`) | Không | Lưu trạng thái bộ điều tiết phân tán: `capacity (5)`, `refill_rate (5)`, `tokens`, `last_refill_ms`, `window_sec`, `window_used`, `aged_used`, `last_high_ts`, `blocked_until_ms`, `version`. |
| **`gateway-idempotency`** | `request_id` (`S`) | `ttl_epoch` (`24h`) | Khóa chống xử lý trùng lặp cho SQS Standard: `status` (`IN_FLIGHT` → `COMPLETED` / `DROPPED_<4xx>`), `updated_at_ms` (tự thu hồi lock nếu `IN_FLIGHT` treo > 60s). |
| **`mock-api-rate-window`** | `second_epoch` (`N`) | `ttl_epoch` (`5 phút`) | Bộ đếm độc lập giúp `rlg-mock-api` hoàn toàn stateless: `UpdateExpression: "ADD req_count :one SET ttl_epoch = :ttl"`; vượt `MAX_RPS = 5` trả HTTP `429` kèm header `Retry-After: 1`. |

> **Đánh đổi thiết kế DynamoDB (*Module 5*):** Bảng `rate-limit-token-bucket` dùng `ConsistentRead: true` để tránh đọc phải số token cũ sau lượt trừ vừa hoàn tất, chấp nhận **tiêu thụ gấp đôi RCU** so với *Eventually Consistent Read*. Ở Phase 1 (1 dịch vụ đích `default-mock-api`, trần `5 req/s`), lưu lượng trên 1 partition rất nhỏ; tuy nhiên khi mở rộng đa dịch vụ / RPS rất lớn ở Phase 2, mô hình 1 key có thể tạo *hot partition* và không nên dựa vào DynamoDB Global Tables (*last writer wins*, chỉ nhất quán cuối cùng xuyên Region) để giữ trần cứng toàn cục. Trong kiểm thử Test 3, việc tra cứu trạng thái 20 bản ghi dùng `dynamodb batch-get-item` (giới hạn `100 items / 16 MB`) thay cho lệnh `Scan` tốn kém.

### 3.3. Thuật toán Dual-Guard Token Bucket kết hợp Priority Scheduling with Aging (MLFQ)

Thuật toán điều phối cốt lõi (`src/shared/rate-limiters/token-bucket.mjs`) kết hợp cơ chế lập lịch CPU **Priority Scheduling with Aging** (lấy cảm hứng từ thăng hạng tiến trình trong **MLFQ – Multilevel Feedback Queue**) với bộ lọc tốc độ hai lớp **Dual-Guard**:

1. **Phân loại 3 lớp ưu tiên (`classifyMessage`):**
   - **`HIGH`:** Mọi bản tin có `priority === "high"`.
   - **`AGED_LOW`:** Bản tin `low` có thời gian chờ `nowMs - enqueuedAtMs >= 15000ms` (`AGING_THRESHOLD_MS`).
   - **`NORMAL_LOW`:** Bản tin `low` chưa chạm ngưỡng thăng hạng `15s`.
2. **Chuỗi 5 cổng kiểm tra tuần tự trong `calculateNextBucketState`:**
   - **Cổng 1 – Circuit Breaker:** Chặn mọi request nếu `nowMs < blocked_until_ms` (`CIRCUIT_OPEN`), tự động đóng lại sau hết thời gian nghỉ upstream (`Retry-After` hoặc `1000ms`).
   - **Cổng 2 – Guard Band cuối giây (`GUARD_START_MS = 850ms`):** Khóa cấp token khi `nowMs % 1000 >= 850` (`GUARD_BAND`), tạo khoảng đệm 150 ms bù độ trễ mạng để hạn chế request bị trượt sang cửa sổ giây kế tiếp của Mock API.
   - **Cổng 3 – Fixed Window trần cứng (`window_used < 5`):** Đảm bảo trong mỗi `second_epoch` không vượt quá `5` request dù token bucket được nạp thêm.
   - **Cổng 4 – Token Bucket liên tục:** Nạp tuyến tính `available_tokens = min(5, tokens + (Δt / 1000) × 5)`, yêu cầu tối thiểu `available_tokens >= 1`.
   - **Cổng 5 – Luật điều phối MLFQ & Chống đói:**
     - Định nghĩa trạng thái luồng `HIGH` rảnh: `isHighIdle = (last_high_ts === 0) || (nowMs - last_high_ts >= 1100ms)`. Ngưỡng `1100ms > 1000ms` giúp giữ quyền ưu tiên cho `HIGH` xuyên qua khoảng nghỉ Guard Band cuối giây.
     - **`HIGH`:** Được cấp token ngay và cập nhật `last_high_ts = nowMs`.
     - **`AGED_LOW`:** Khi `HIGH` đang bận, được đảm bảo tối thiểu `AGED_QUOTA = 1 slot/giây` để chống đói; khi `HIGH` rảnh (`isHighIdle`), được mở toàn bộ băng thông để tránh nghẽn cổ chai `1 req/s`.
     - **`NORMAL_LOW`:** Phải nhường (`YIELD_TO_HIGH`) khi `HIGH` đang bận; ngay cả khi `HIGH` rảnh vẫn giữ lại tối thiểu `1` token dự phòng (`available_tokens >= 2`, lý do `RESERVE_HEADROOM`) sẵn sàng đón burst đột ngột của `HIGH`.
3. **Chống tranh chấp & Xử lý lỗi theo từng tin trong batch (`src/consumer/index.mjs`):**
   - Đọc bảng token bucket bằng **`ConsistentRead: true`** và ghi nguyên tử bằng **`ConditionExpression: "version = :expectedVer"`** (`version + 1`); nếu xảy ra xung đột `ConditionalCheckFailedException` (`LOCK_CONTENTION`), chờ ngẫu nhiên `20–59ms` (jitter) rồi thử lại. Khi gặp `YIELD_TO_HIGH`, `consumer` dùng `yieldBackoffMs` tăng dần từ `150ms` (hệ số `1.5`, trần `600ms`).
   - **Paced Pipelining & Quỹ thời gian an toàn:** Sau khi nhận token, Consumer phát HTTP call bất đồng bộ (`AbortSignal.timeout(4000)`) rồi lấy token kế tiếp để giữ nhịp tối đa `5 req/s`, cuối cùng gom kết quả qua `Promise.allSettled`. Khi `getRemainingTimeInMillis() <= 8000ms` (`SAFETY_MARGIN_MS`), Consumer dừng vòng lặp, nhả lock tin đang chờ, giảm Visibility Timeout của đuôi batch xuống `5s` (`ChangeMessageVisibilityBatch`) và trả về `batchItemFailures` để SQS giao lại nhanh.
   - **Phân loại phản hồi upstream (*Module 2* & *Module 10*):** `2xx` đánh dấu `COMPLETED` (SQS xóa tin); lỗi client `4xx` trừ `429` đánh dấu `DROPPED_<status>` và xóa tin (không retry vô ích); lỗi tạm thời `429/5xx/timeout` nhả lock Idempotency, mở Circuit Breaker (`tripCircuitBreakerInDynamoDB`), đặt `ChangeMessageVisibility` theo **backoff tuyến tính có trần + jitter** `min(30, 5 * receiveCount) + rand(0..2)` (`5–27s` với High, `5–32s` với Low — khác với exponential backoff mặc định của AWS SDK) và trả về `batchItemFailures`. Khi vượt `maxReceiveCount` (High=`5`, Low=`10`), SQS redrive sang DLQ sau lần nhận thứ 5 (hoặc 10) thất bại.

---

## 4. TRIỂN KHAI HẠ TẦNG TỰ ĐỘNG BẰNG CLOUDFORMATION (IaC)

Toàn bộ hạ tầng ứng dụng được định nghĩa trong 1 template duy nhất [`infra/template.yaml`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/infra/template.yaml) và tự động hóa triển khai/dọn dẹp qua [`scripts/deploy.sh`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/scripts/deploy.sh) và [`scripts/cleanup.sh`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/scripts/cleanup.sh).

### 4.1. Danh mục 37 tài nguyên triển khai trong Stack `rate-limited-api-gateway-stack`

Template khai báo `38` định nghĩa tài nguyên; ở chế độ Tuần 2 (`RequireIngressApiKey = false`), điều kiện `OpenIngress` chỉ tạo `IngressDeploymentOpen` (bỏ qua `IngressDeploymentSecured`) nên tổng cộng **`37` tài nguyên** được khởi tạo thực tế:

| Nhóm dịch vụ | Số lượng | Tài nguyên vật lý đã tạo tại `us-east-1` | Cấu hình nổi bật & Tagging |
| :--- | :---: | :--- | :--- |
| **Amazon SQS** | 4 | `rlg-high-priority-queue`, `rlg-low-priority-queue`, `rlg-high-priority-dlq`, `rlg-low-priority-dlq` | Bật `SqsManagedSseEnabled: true` (**SSE-SQS** miễn phí, tránh lỗi quyền KMS trên Lab — khác **SSE-KMS**), `VisibilityTimeout: 180s`, Long Polling `10s`, Redrive `5` (High) / `10` (Low), DLQ giữ tin 14 ngày |
| **Amazon DynamoDB** | 3 | `rate-limit-token-bucket`, `gateway-idempotency`, `mock-api-rate-window` | `BillingMode: PAY_PER_REQUEST`, bật TTL cho bảng Idempotency & Mock Window |
| **AWS Lambda & ESM** | 8 | 4 hàm (`rlg-producer`, `rlg-consumer-high`, `rlg-consumer-low`, `rlg-mock-api`), 2 SQS ESM, 2 Invoke Permissions | Runtime `nodejs22.x`, Role `LabRole`, tổng `RC = 10` (`4/2/2/2`), X-Ray `Active`, `ReportBatchItemFailures` |
| **Amazon API Gateway** | 13 | REST API `rlg-ingress-gateway-api` (`vc7lo3upw3`, stage `prod`, Usage Plan `20 rps`, API Key `3mhj5zo4z3`) & HTTP API `rlg-mock-third-party-api` (`hfbz97f425`) | Tách điều kiện `IngressDeploymentOpen` (Tuần 2) / `IngressDeploymentSecured` (Tuần 3); bật X-Ray stage `prod` |
| **CloudWatch & SNS** | 9 | 4 Log Groups (`/aws/lambda/rlg-*`), Dashboard `RateLimitedApiGateway-Dashboard` (5 widget), 3 Alarms (`rlg-high-dlq-messages-detected`, `rlg-low-dlq-messages-detected`, `rlg-mock-429-detected`), SNS Topic `rlg-gateway-alerts` | Log Retention `7 ngày` tối ưu chi phí; Metric Math tính `Gateway Success Rate (%)` từ EMF Logs |
| **Nền tảng (ngoài Stack)** | 2 | S3 Bucket `rate-limit-gateway-24110239-us-east-1` & SSM Parameter `/rate-limit-gateway/mock-api-key` | Bật S3 **Versioning + SSE-S3 (AES-256)**; SSM kiểu **`SecureString`** (tạo ngày `16/12/2026`); giữ lại khi `cleanup.sh` xóa stack |

*22 tài nguyên chính hỗ trợ tagging trong `infra/template.yaml` (4 SQS/DLQ, 3 DynamoDB, 4 Log Groups, 4 Lambda, 2 API Gateway, 2 Stage, API Key, Usage Plan, SNS Topic) đều được gắn đủ 2 thẻ `Project=rate-limited-api-gateway` và `Owner=24110239-DinhDucKhang` (kèm cờ `--tags` cấp stack trong `deploy.sh`); 15 tài nguyên còn lại gồm 9 sub-resource/permission (Route, Integration, Resource, Method, Deployment, UsagePlanKey, Lambda Permission), 2 SQS ESM, 1 Dashboard và 3 CloudWatch Alarms chưa gắn tag tường minh (sẽ bổ sung tag cho 3 Alarms ở Tuần 3).*

### 4.2. Kết quả triển khai thực tế qua `scripts/deploy.sh`

Quy trình `deploy.sh` tự động chạy 7 bước liên hoàn: kiểm tra `11/11` Unit Test → xác minh SSM SecureString → bật S3 Versioning & SSE-S3 → đóng gói `package.json` + `src/` (tận dụng AWS SDK v3 tích hợp sẵn của `nodejs22.x`, không cần `node_modules`) và băm SHA-256 (`builds/gateway-v2-a7b437cfe1d8.zip`) → upload lên S3 → chạy `aws cloudformation deploy` → xuất bảng `Outputs`:

- **`DispatchEndpointUrl`:** `https://vc7lo3upw3.execute-api.us-east-1.amazonaws.com/prod/v1/dispatch`
- **`MockApiEndpointUrl`:** `https://hfbz97f425.execute-api.us-east-1.amazonaws.com/external/v1/notify`
- **`IngressApiKeyId`:** `3mhj5zo4z3` *(sẵn sàng kích hoạt ở Tuần 3)*
- **`AlertsTopicArn`:** `arn:aws:sns:us-east-1:381491897911:rlg-gateway-alerts`

> **Ghi chú mô hình IaC & Triển khai (*Modules 3 & 13*):** Quy trình `npm test` → đóng gói `.zip` (băm SHA-256) → upload S3 (bật sẵn `Versioning` và `SSE-S3 AES-256` trước khi ghi object, do SSE-S3 không mã hóa ngược dữ liệu cũ) → `aws cloudformation deploy` là quy trình **scripted build–test–deploy chạy tay qua CLI**. Template `infra/template.yaml` sử dụng **6/9 mục** chuẩn CloudFormation (`AWSTemplateFormatVersion`, `Description`, `Parameters`, `Conditions`, `Resources` với `DependsOn`, `Outputs`); chưa dùng `Metadata`, `Mappings` (chỉ 1 Region `us-east-1`) và `Transform` (không dùng AWS SAM / CodePipeline vì terminal Learner Lab thiếu `sam` CLI và quy định Lab không cho phép tạo mới IAM service role/execution role).

---

## 5. KẾT QUẢ KIỂM THỬ, GIÁM SÁT THỰC TẾ & BỘ MINH CHỨNG TUẦN 2

### 5.1. Kiểm thử Unit Test cục bộ (`npm test` – Pass 11/11)

Mở rộng từ `6` lên **`11` test cases** (`tests/token-bucket.test.mjs`, thời gian chạy `113.53 ms`, pass `11/11`) bao phủ toàn bộ biên thuật toán mới: trần cứng `5 req/s` (`WINDOW_FULL`), Guard Band `850ms`, `NORMAL_LOW` nhường `HIGH` xuyên qua đầu giây mới (`< 1100ms`), `NORMAL_LOW` chạy khi `HIGH` rảnh và giữ `RESERVE_HEADROOM ≥ 2`, thăng hạng MLFQ `AGED_LOW ≥ 15s` (`1 slot/s` khi High bận và mở toàn băng thông khi High rảnh), Circuit Breaker (`CIRCUIT_OPEN`), `Service Registry` từ chối service lạ, và `Producer` validate `400` / payload `> 256 KB` / trả `202` kèm `expiresAtMs`.

### 5.2. Kết quả 5 kịch bản Component Test end-to-end trên AWS thật (`--full-aging`)

Thực thi bộ kiểm thử [`tests/week2-component-test.mjs`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/tests/week2-component-test.mjs) trực tiếp với hạ tầng đang chạy tại Account `381491897911` (`us-east-1`), toàn bộ **5/5 kịch bản PASS** (ảnh [`02_component_test_pass.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week2/02_component_test_pass.png)):

| Kịch bản kiểm thử | Phương pháp & Tải thử nghiệm | Kết quả đo thực tế trên AWS | Kết luận |
| :--- | :--- | :--- | :---: |
| **Test 1 – Mock API Auth & Hard Limit** | Gửi request sai `X-Mock-Api-Key`, sau đó warm-up 2 container và bắn `8` request trực tiếp vào `MockApiEndpointUrl` theo `4 đợt × 2` (`<= RC=2`) trong cùng 1 giây | Từ chối sai key với HTTP **`401`**; `8` request hoàn tất trong **`689 ms`** thuộc đúng 1 `second_epoch` (`1797493692`): **`200 OK = 5`**, **`429 = 3`**, lỗi khác `= 0` | **PASS** |
| **Test 2 – Producer Validation & Routing** | Gửi JSON lỗi, service lạ (`unknown-service`), cùng 1 tin `HIGH` và 1 tin `LOW` hợp lệ tới `POST /v1/dispatch` | Chặn input lỗi với HTTP **`400`**; định tuyến đúng `HIGH`/`LOW` và trả ngay HTTP **`202 Accepted`** | **PASS** |
| **Test 3 – Priority & Rate Limiting** | Đẩy trước `12` tin `LOW` rồi đẩy tiếp `8` tin `HIGH`; polling DynamoDB `gateway-idempotency` (`batch-get-item`) đến khi hoàn tất `20/20` | Hoàn tất **`High = 8/8`**, **`Low = 12/12`**; mốc hoàn tất trung bình `High = 1797493694797ms` sớm hơn `Low = 1797493698489ms` (**chênh lệch `3692 ms`**); kiểm tra trực tiếp `blocked_until_ms < test3StartMs` (không kích hoạt Circuit Breaker / `0` lỗi `429`) | **PASS** |
| **Test 5 – MLFQ Aging (Anti-Starvation)** | Đẩy `1` tin `LOW` rồi bơm liên tục `75` tin `HIGH` (`15 đợt × (3+2)` mỗi `900ms`, duy trì vượt `5 req/s` trong `~15s`) | Tin `LOW` sau khi chờ đủ ≥ 15s tự động thăng hạng **`AGED_LOW`**, chiếm `1 slot/s` giữa bão `HIGH` và đạt trạng thái **`COMPLETED`** (đối chiếu gián tiếp qua Dashboard không có `429` ngoài Test 1) | **PASS** |
| **Test 4 – Error Handling & DLQ (Chạy cuối)** | Gửi đồng thời 1 tin `simulateStatus: 400` và 1 tin `simulateStatus: 500` (`X-Priority: high`) | Tin `400` bị loại bỏ ngay với trạng thái **`DROPPED_400`** (không retry); tin `500` chạy đủ 5 chu kỳ backoff (`5→10→15→20→25s`, tổng `~75–85s`) rồi tự động redrive sang **`rlg-high-priority-dlq`** | **PASS** |

### 5.3. Phân tích dữ liệu vận hành thực tế từ DynamoDB, SQS DLQ và CloudWatch Dashboard

Đối chiếu chéo ảnh CLI [`03_dlq_and_bucket_cli.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week2/03_dlq_and_bucket_cli.png), SQS Console [`05_sqs_queues_dlq.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week2/05_sqs_queues_dlq.png) và CloudWatch Dashboard [`09_cloudwatch_dashboard.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week2/09_cloudwatch_dashboard.png):

- **Trạng thái DynamoDB Token Bucket (`default-mock-api`):** Ghi nhận `version = 208` (208 lượt cấp phát token nguyên tử thành công qua các đợt chạy test), `capacity = 5`, `refill_rate = 5`, `tokens = 4`, `window_used = 1`. Đáng chú ý, mốc `last_high_ts = 1797493771660` và `blocked_until_ms = 1797493772784` chênh đúng **`1124 ms`**, khớp thời điểm lượt retry lỗi `500` cuối cùng kích hoạt Circuit Breaker khóa mạch `~1000 ms`.
- **Trạng thái SQS Dead-Letter Queue:** `rlg-high-priority-dlq` ghi nhận **`2` messages available** (tương ứng 2 lượt thực thi kịch bản kiểm thử ở phút `07:46 UTC` và `07:48 UTC`, mỗi lượt tạo 1 tin `simulateStatus: 500` rơi vào DLQ sau 5 lần retry), cả 4 hàng đợi đều hiển thị mã hóa `Amazon SQS key (SSE-SQS)`.
- **Giải trình các chỉ số trên CloudWatch Dashboard (5 widget):**
  - *Mock API Observed RPS & 429 Count:* Hai đỉnh `Max Observed RPS = 8` và `429 Throttled Count = 3` xuất phát từ **Test 1 gọi trực tiếp** Mock API (bỏ qua Gateway) để chứng minh giới hạn cứng `5 req/s`; do widget dùng `Statistic: Maximum` trong `Period: 60s` nên đỉnh `8` phủ lên các giây chạy `<= 5 req/s` của Test 3/Test 5 cùng phút.
  - *Gateway Success Rate (%) via Metric Math:* Đạt **`97.03%`** trong phút chạy toàn bộ đợt test (`98` thành công từ Test 2/3/5 trên `101` lượt gọi gồm `1` lỗi `400` và `2` lượt retry `500` trong cùng phút), sau đó giảm về `0%` ở phút kế tiếp khi hàng đợi chính chỉ còn lại các lượt retry đơn lẻ của tin `t4-err500`.
  - *End-to-End Latency by Class:* Xuất hiện rõ điểm dữ liệu nhóm **`AGED_LOW`** quanh ngưỡng `~15–16s` (xác thực trực tiếp cơ chế thăng hạng MLFQ), còn nhánh `HIGH` tăng lên `41.6s` ở cuối chu kỳ do tính thời gian tích lũy backoff của tin lỗi `500` mang priority `high`.
  - *API Gateway Ingress:* Độ trễ ban đầu đạt **`353.2 ms`** do cold start của `rlg-producer`, sau đó giảm mạnh và ổn định quanh **`~34.8 ms`** khi môi trường thực thi được tái sử dụng.

### 5.4. Dọn dẹp tài nguyên & Quản lý chi phí Tuần 2

Sau khi hoàn tất kiểm thử và thu thập đủ ảnh minh chứng, toàn bộ `37` tài nguyên trong stack đã được xóa sạch bằng lệnh `bash scripts/cleanup.sh` và xác minh lại qua AWS CLI (`list-stacks --stack-status-filter DELETE_COMPLETE`, kiểm tra rỗng Lambda và SQS `rlg-*`). Chi phí ghi nhận trên AWS Learner Lab sau Tuần 2 vẫn giữ ở mức **`$0 / $50`**.

> **Lưu ý dọn dẹp Tuần 4 (*Module 3*):** Vì S3 bucket nền tảng `rate-limit-gateway-24110239-us-east-1` đã bật **Versioning**, việc xóa chỉ bằng object key sẽ chỉ tạo *delete marker* (mỗi version cũ vẫn tồn tại và tính phí lưu trữ). Ở bước dọn dẹp cuối kỳ Tuần 4, cần liệt kê và xóa toàn bộ các phiên bản `.zip` cũ theo `VersionId` trước khi chụp bằng chứng cleanup cuối cùng.

### 5.5. Danh mục Bộ ảnh Minh chứng (Screenshots) Tuần 2

| STT | Tệp minh chứng | Dịch vụ / Công cụ | Nội dung xác minh (Account `381491897911`, Region `us-east-1`, Thời gian) | Trạng thái |
| :---: | :--- | :--- | :--- | :---: |
| 1 | [`evidence/week2/01_deploy_cli_outputs.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week2/01_deploy_cli_outputs.png) | AWS CLI / CloudFormation | Pass `11/11` Unit Test, upload gói `.zip` có mã băm SHA-256, deploy thành công & bảng `Outputs` (`$0 of $50`) | Đã lưu |
| 2 | [`evidence/week2/02_component_test_pass.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week2/02_component_test_pass.png) | Node.js / AWS CLI | Toàn bộ 5 kịch bản `week2-component-test.mjs --full-aging` PASS (`689ms`, chênh `3692ms`, không lỗi `429` trong Test 3) | Đã lưu |
| 3 | [`evidence/week2/03_dlq_and_bucket_cli.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week2/03_dlq_and_bucket_cli.png) | SQS / DynamoDB CLI | Xác minh `rlg-high-priority-dlq` có `2` tin và item `rate-limit-token-bucket` (`version=208`, `blocked_until_ms`) | Đã lưu |
| 4 | [`evidence/week2/04_cfn_stack_resources.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week2/04_cfn_stack_resources.png) | CloudFormation Console | Stack `rate-limited-api-gateway-stack` trạng thái `CREATE_COMPLETE` với `37` tài nguyên | Đã lưu |
| 5 | [`evidence/week2/05_sqs_queues_dlq.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week2/05_sqs_queues_dlq.png) | Amazon SQS Console | 4 hàng đợi `rlg-*`, bật mã hóa `SSE-SQS`, `rlg-high-priority-dlq` có `2` tin available | Đã lưu |
| 6 | [`evidence/week2/06_dynamodb_tables.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week2/06_dynamodb_tables.png) | DynamoDB Console | 3 bảng `rate-limit-token-bucket`, `gateway-idempotency`, `mock-api-rate-window` chế độ `On-demand` | Đã lưu |
| 7 | [`evidence/week2/07_lambda_functions_rc.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week2/07_lambda_functions_rc.png) | AWS Lambda Console | 4 hàm `rlg-producer`, `rlg-consumer-high`, `rlg-consumer-low`, `rlg-mock-api` (`Node.js 22.x`, `Zip`; sẽ bổ sung ảnh chi tiết `RC` & ESM ở Tuần 3) | Đã lưu |
| 8 | [`evidence/week2/08_apigw_apis.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week2/08_apigw_apis.png) | API Gateway Console | Cả 2 API `rlg-ingress-gateway-api` (REST, `vc7lo3upw3`) và `rlg-mock-third-party-api` (HTTP, `hfbz97f425`) | Đã lưu |
| 9 | [`evidence/week2/09_cloudwatch_dashboard.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week2/09_cloudwatch_dashboard.png) | CloudWatch Console | Dashboard `RateLimitedApiGateway-Dashboard` hiển thị đầy đủ 5 widget có dữ liệu thật | Đã lưu |
| 10 | [`evidence/week2/10a_cleanup_complete.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week2/10a_cleanup_complete.png) | CloudFormation CLI | Kết quả chạy `scripts/cleanup.sh` xóa hoàn tất toàn bộ stack cuối phiên | Đã lưu |
| 11 | [`evidence/week2/10b_cleanup_verified.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week2/10b_cleanup_verified.png) | AWS CLI | Xác minh `DELETE_COMPLETE`, không còn Lambda/SQS `rlg-*` kèm đầy đủ Account ID, Region, thời gian | Đã lưu |

---

## 6. TỔNG KẾT KẾT QUẢ TUẦN 2 VÀ KẾ HOẠCH TUẦN 3

### 6.1. Đánh giá mức độ hoàn thành Tuần 2

| Hạng mục công việc | Kết quả đạt được | Trạng thái |
| :--- | :--- | :---: |
| Rà soát Modules 2–13 & Tái thiết kế v2.1 | Loại bỏ gọi chéo Lambda, chuyển sang SQS ESM, áp dụng Dual-Guard Token Bucket + MLFQ Aging, quy hoạch `RC = 4/2/2/2` | Hoàn thành |
| Bộ sơ đồ Kiến trúc & Sequence v2 | Hoàn thiện và đồng bộ nhãn tên tài nguyên (`rlg-*`) & các thông số chính với hạ tầng triển khai trên Draw.io | Hoàn thành |
| Mã nguồn Core & Unit Test | Hoàn thiện đầy đủ `src/` (`nodejs22.x`, stateless, reuse client, EMF, Idempotency, Circuit Breaker), pass `11/11` Unit Test | Hoàn thành |
| Tự động hóa IaC & Triển khai AWS | Đóng gói `37` tài nguyên triển khai (`22` tài nguyên chính gắn đủ tag) vào `infra/template.yaml`, dựng và dọn sạch qua `deploy.sh` / `cleanup.sh` tại `us-east-1` | Hoàn thành |
| Component Test & Minh chứng | Pass `5/5` kịch bản end-to-end (`--full-aging`), thu thập đủ `11` ảnh minh chứng tại `evidence/week2/`, giữ chi phí `$0 / $50` | Hoàn thành |

### 6.2. Kế hoạch triển khai Tuần 3 (Integration, Security, Monitoring & Automation)

1. **Kích hoạt bảo mật Ingress & siết chính sách truyền tải/cache:**
   - Triển khai lại stack với `REQUIRE_API_KEY=true bash scripts/deploy.sh` (`IngressDeploymentSecured`), kiểm chứng API Gateway từ chối request thiếu/sai `x-api-key` với mã `403 Forbidden`.
   - Bổ sung TTL ngắn (ví dụ `5 phút`) cho bộ nhớ đệm khóa bí mật trong `src/shared/ssm-cache.mjs` (tránh giữ khóa cũ khi xoay vòng SSM parameter – *Module 9*).
   - Rà soát bổ sung `AWS::SQS::QueuePolicy` (chặn HTTP qua `aws:SecureTransport: false`), `AWS::SNS::TopicPolicy`, `Tags` cho 3 CloudWatch Alarms và S3 Bucket Policy bắt buộc HTTPS (*Modules 3 & 10*).
   - Trình bày bảng **Shared Responsibility Model**, đề xuất mô hình IAM Least-Privilege tách 4 role riêng ở production (*Module 4*), phân tích giới hạn **`TLS_1_0` vs ACM/custom domain** và vai trò **AWS STS** (`voclabs`, `LabRole`) cùng ràng buộc *CloudTrail – no CloudWatch Logs* trên Learner Lab (*Module 12 & Student Guide*).
2. **Hoàn thiện Giám sát, Cảnh báo & Tracing (Observability):**
   - Bật **Access Logging (JSON)** cho API Gateway stage `prod` và bổ sung widget `IntegrationLatency` vào Dashboard (*Module 6*).
   - Đăng ký và xác nhận email (**`ConfirmSubscription`**) vào SNS Topic `rlg-gateway-alerts`, cân nhắc thêm `FilterPolicy` tách cảnh báo DLQ và `429`, sau đó kích hoạt kiểm thử thực tế để chụp minh chứng trạng thái `In alarm` và email nhận được (*Module 10*).
   - Khai thác **AWS X-Ray Service Map & Traces** để phân rã độ trễ từng chặng, và đồng bộ cấu hình Dashboard/Alarms tham chiếu vào `observability/`.