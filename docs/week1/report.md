# BÁO CÁO KỸ THUẬT VÀ KẾT QUẢ TRIỂN KHAI – TUẦN 1
## HỆ THỐNG GATEWAY ĐIỀU TIẾT GỌI API BÊN THỨ BA VỚI HÀNG ĐỢI ƯU TIÊN VÀ TOKEN BUCKET (`rate-limited-api-gateway`)

- **Môn học:** Điện toán đám mây (Cloud Computing – Đợt 2, HK1 2026–2027)
- **Nhóm đề tài:** Serverless (Số lượng: 01 thành viên)
- **Sinh viên thực hiện:** Đinh Đức Khang – MSSV: `24110239`
- **Giảng viên hướng dẫn (GVHD):** TS. Huỳnh Xuân Phụng

### Tóm tắt báo cáo công việc Tuần 1

| Hạng mục | Nội dung chi tiết |
| :--- | :--- |
| **Nhiệm vụ Tuần 1** | Nghiên cứu dịch vụ Serverless, chốt kiến trúc hệ thống, vẽ sơ đồ v1, đặc tả API/DynamoDB và dựng hạ tầng nền tảng trên AWS Learner Lab. |
| **Thời gian thực hiện** | Từ ngày `04/12/2026` đến ngày `10/12/2026` (Tổng thời lượng: **14.5 giờ** $\ge 8.0\text{ giờ/tuần}$). |
| **Môi trường AWS** | AWS Academy Learner Lab `[197937]` — Account ID: `381491897911` — Region: `us-east-1` — Role: `LabRole`. |
| **Trạng thái Tuần 1** | **Hoàn thành** (Đã dựng S3 Bucket nền tảng gắn Tag chuẩn, hoàn thiện 2 sơ đồ Draw.io và pass `6/6` Unit Test cục bộ). |
| **Mã nguồn dự án** | [https://github.com/zzDucKhang/serverless-rate-limit-gateway](https://github.com/zzDucKhang/serverless-rate-limit-gateway) |

---

> **Phạm vi báo cáo Tuần 1:** Trong Tuần 1, sinh viên hoàn thiện việc nghiên cứu dịch vụ và giới hạn môi trường AWS Academy Learner Lab, thiết kế kiến trúc tổng thể và tự vẽ bộ sơ đồ v1 (System Architecture & Sequence Diagram) trên Draw.io, đặc tả hợp đồng giao tiếp (API Contract) & mô hình dữ liệu DynamoDB, khởi tạo khung mã nguồn Node.js (`src/`) kèm 6 Unit Test ở môi trường cục bộ và dựng tài nguyên nền tảng (xác minh `LabRole`, kiểm tra Default VPC, tạo S3 Bucket và gắn Tag chuẩn) tại Region `us-east-1`. Các dịch vụ lõi gồm Amazon API Gateway, Amazon SQS (High/Low + DLQ), AWS Lambda (Producer/Consumer/Mock API), Amazon DynamoDB, Amazon EventBridge Scheduler và Amazon CloudWatch là **kiến trúc mục tiêu dự kiến triển khai ở Tuần 2–3**.

- **Bảng phân rã công việc Tuần 1:** [docs/week1/tasks.md](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/docs/week1/tasks.md)
- **Nhật ký công việc Tuần 1 (Appendix A):** [logs/week1.md](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/logs/week1.md)
- **Khai báo sử dụng AI (Appendix B):** [AI_USAGE.md](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/AI_USAGE.md)

---

## 1. TỔNG HỢP GIỚI HẠN & QUY ĐỊNH TRÊN AWS LEARNER LAB

| Tiêu chí / Tài nguyên | Quy định & Giới hạn của AWS Learner Lab | Giải pháp & Áp dụng cho dự án `rate-limited-api-gateway` |
| :--- | :--- | :--- |
| **Budget / Chi phí** | Learner Lab cấp credit cố định cho khóa học; tài khoản sẽ bị vô hiệu hóa nếu cạn credit. | Áp dụng 100% kiến trúc Serverless (pay-per-use), DynamoDB chế độ On-Demand; theo dõi chi phí định kỳ qua Billing Dashboard & Cost Explorer. |
| **Region cho phép** | Chỉ sử dụng `us-east-1` hoặc `us-west-2` theo quy định môn học. | Cố định toàn bộ tài nguyên tại **`us-east-1` (N. Virginia)** để tránh phát sinh phí truyền dữ liệu liên vùng. |
| **Quyền hạn IAM** | Không được phép tạo mới IAM User, Group hoặc Role; sử dụng sẵn **LabRole** và LabInstanceProfile. | Gắn trực tiếp `arn:aws:iam::381491897911:role/LabRole` làm Execution Role cho tất cả hàm AWS Lambda. |
| **Quy định Tagging** | Bắt buộc gắn 2 thẻ `Project` và `Owner` cho mọi tài nguyên khởi tạo. | Gắn đồng bộ 2 Tag chuẩn:<br>• `Project: rate-limited-api-gateway`<br>• `Owner: 24110239-DinhDucKhang` |
| **Lambda Concurrency** | Giới hạn **≤ 10 concurrent executions** trên mỗi Region đối với tài khoản Learner Lab. | Quy hoạch phân bổ cho Tuần 2: cấu hình **Reserved Concurrency = 1** trên Lambda Consumer (và `1` trên Mock API) để khóa cứng luồng rút tin & ngưỡng test; dành **8–9 concurrency còn lại** cho Lambda Producer tiếp nhận tải đồng thời. |
| **EC2 & Storage (EBS)** | EC2 nano → large (≤ 9 instances, ≤ 32 vCPU); EBS ≤ 100 GB. | Không sử dụng EC2/EBS; toàn bộ xử lý chạy trên AWS Lambda và lưu trữ trạng thái trên DynamoDB / S3. |
| **Storage (Amazon S3)** | Tên bucket phải duy nhất toàn cầu; bật chặn truy cập công khai. | Đã khởi tạo bucket `rate-limit-gateway-24110239-us-east-1` kèm BlockPublicAccess và bộ Tag chuẩn. |
| **Hạ tầng dưới dạng Mã (IaC)** | Khuyến khích dùng template/script trên Git để tái lập hệ thống. | Chuẩn bị sẵn `infra/template.yaml` (AWS SAM / CloudFormation) và `scripts/` để tự động hóa triển khai và dọn dẹp. |



---

## 2. KIẾN TRÚC DỰ KIẾN, VAI TRÒ DỊCH VỤ & LỘ TRÌNH MỞ RỘNG

Dự án đóng vai trò là một **Outbound Rate-Limiting Gateway Service** nằm trung gian giữa các microservice nội bộ (Client) và API bên thứ ba (Third-Party API bị giới hạn ngưỡng cứng **5 requests/giây**).

1. **Amazon API Gateway:** Cổng tiếp nhận API quản lý hoàn toàn ở tầng Application (Layer 7), hỗ trợ kiểm tra tham số và Throttling. Trong dự án, API Gateway dùng tại cổng vào chính (`POST /v1/dispatch`) để chuyển tiếp đồng bộ tới Lambda Producer và làm endpoint giả lập cho Mock Third-Party API (`5 req/s`).
2. **AWS Lambda & Reserved Concurrency:** Dịch vụ điện toán không máy chủ hướng sự kiện, tính phí theo mili-giây thực thi. Hệ thống dùng 3 hàm Lambda chạy dưới quyền `LabRole`: `Producer` (định tuyến SQS và phát `Async Wake-up`), `Consumer` (khóa cứng `Reserved Concurrency = 1` để bảo đảm duy nhất 1 tiến trình rút tin và kiểm tra Token Bucket tại một thời điểm, dành 8–9 suất còn lại trong quỹ 10 concurrency cho Producer), và `Mock API` (`5 req/s`).
3. **Amazon SQS (Standard Queues & DLQ):** Hàng đợi thông điệp phân tán giúp tách biệt tốc độ tiếp nhận đầu vào với tốc độ xử lý đầu ra. Hệ thống chia 2 hàng đợi `high-priority-queue` và `low-priority-queue`, mỗi hàng đợi gắn kèm 1 DLQ (`maxReceiveCount = 3`) để cô lập bản tin lỗi.
4. **Amazon DynamoDB:** Cơ sở dữ liệu NoSQL Key-Value độ trễ dưới 10 ms. Bảng `rate-limit-token-bucket` dùng chế độ `On-Demand` (`PAY_PER_REQUEST`, Partition Key: `service_id`) và cập nhật nguyên tử bằng `ConditionExpression` để chống tranh chấp đồng thời.
5. **Amazon EventBridge Scheduler, CloudWatch & S3:** EventBridge kích hoạt Consumer định kỳ (`Fallback Sweep: 1 min`) phòng trường hợp còn tin tồn; S3 (`rate-limit-gateway-24110239-us-east-1`) lưu gói mã nguồn Lambda và kết quả test; CloudWatch thu thập `SuccessRate`, `EndToEndLatency` và `Mock429Count` ở Tuần 3.

### 2.1. Vai trò từng dịch vụ trong kiến trúc mục tiêu

| Dịch vụ AWS | Vai trò trong hệ thống | Trạng thái Tuần 1 |
| :--- | :--- | :---: |
| **Amazon API Gateway** | Tiếp nhận HTTP Request `POST /v1/dispatch` ở tầng Application (Layer 7), đọc header `X-Priority` và `X-Target-Service` rồi chuyển tiếp đồng bộ (Sync Invoke) tới Lambda Producer. | Dự kiến Tuần 2 |
| **AWS Lambda (Producer)** | Kiểm tra hợp lệ payload, gắn dấu thời gian tiếp nhận `enqueuedAtMs`, định tuyến bản tin vào hàng đợi SQS tương ứng (`High` hoặc `Low`), phát tín hiệu đánh thức bất đồng bộ (**Async Wake-up, `InvocationType: Event`**) tới Lambda Consumer để xử lý ngay không độ trễ, và trả về mã `202 Accepted`. | Dự kiến Tuần 2 |
| **Amazon SQS (2 Queues + DLQ)** | Phân tách luồng xử lý bằng 2 Standard Queues (`high-priority-queue` và `low-priority-queue`) để hấp thụ lưu lượng tăng đột biến. Mỗi queue gắn kèm 1 **Dead Letter Queue (DLQ)** (`high-priority-dlq`, `low-priority-dlq`) với `maxReceiveCount = 3`. | Dự kiến Tuần 2 |
| **Amazon EventBridge Scheduler** | Đóng vai trò **cơ chế quét dự phòng định kỳ (`Fallback Sweep: 1 min`)** để kích hoạt Lambda Consumer nếu tín hiệu `Async Wake-up` trước đó bị bỏ qua do Consumer đang bận hoặc còn tin tồn đọng trong hàng đợi. | Dự kiến Tuần 2 |
| **AWS Lambda (Consumer)** | Khóa cứng **Reserved Concurrency = 1**. Trong mỗi phiên chạy (`remainingTime > 5s`), Consumer tự lặp liên tục để rút hết bản tin ở hàng đợi `High` trước khi đọc hàng đợi `Low`, kiểm tra Token Bucket trên DynamoDB rồi mới gọi Mock API. Nếu Mock API trả về `200 OK`, Consumer gọi `DeleteMessage`; nếu lỗi `429/5xx`, Consumer giữ lại tin trên queue để SQS retry sau hết Visibility Timeout (tối đa 3 lần trước khi đẩy sang DLQ). | Dự kiến Tuần 2 |
| **Amazon DynamoDB** | Lưu trạng thái Token Bucket (`tokens`, `last_refill_ms`, `capacity=5`, `refill_rate=5`) theo khóa `service_id`; sử dụng `ConditionExpression` để cập nhật nguyên tử (atomic). | Dự kiến Tuần 2 |
| **Mock Third-Party API** | Gồm API Gateway + Lambda Mock mô phỏng dịch vụ bên thứ ba với giới hạn cứng **5 req/s**, trả về HTTP `429 Too Many Requests` nếu vượt ngưỡng. | Dự kiến Tuần 2 |
| **Amazon CloudWatch** | Thu thập Logs và **Custom Metrics** (`SuccessRate`, `EndToEndLatency`, `Mock429Count`) để hiển thị trên Dashboard và cảnh báo (`observability/`). | Dự kiến Tuần 3 |
| **Amazon S3** | Lưu trữ gói mã nguồn triển khai Lambda (`.zip`), template IaC và dữ liệu kết quả kiểm thử. | **Đã triển khai** |

### 2.2. Giải trình thiết kế mạng (Sử dụng Default Environment, không gắn VPC riêng)
1. Mặc định, **AWS Lambda** thực thi bên trong môi trường do dịch vụ AWS quản lý (*Lambda service-managed environment*), có sẵn kết nối ra Internet để gọi endpoint của Mock API bên thứ ba và giao tiếp bảo mật qua HTTPS/TLS với SQS, DynamoDB, CloudWatch thông qua quyền của *LabRole*.
2. Nếu gắn Lambda vào Private Subnet của một Customer VPC, Lambda sẽ mất kết nối Internet mặc định và bắt buộc phải triển khai thêm **NAT Gateway** (tính phí theo giờ và lưu lượng), gây rủi ro cạn credit của Learner Lab. Vì vậy, hệ thống chỉ khảo sát Default VPC ở Tuần 1 để nắm cấu trúc mạng và giữ Lambda chạy ở môi trường mặc định do AWS quản lý (**Không gắn Customer VPC**).

### 2.3. Định hướng mở rộng lên Đề tài lớn (*Path to a Large-Scale Special Topic*)
Kiến trúc Phase 1 đã được tổ chức sẵn các điểm mở rộng (extension points) cho các giai đoạn sau:
- **Phase 2 – Distributed Quota across Multiple Consumers:** Thuật toán Token Bucket trong `src/shared/rate-limiters/token-bucket.mjs` đã cài đặt sẵn **Optimistic Locking** (`ConditionExpression = "last_refill_ms = :expectedTs"`) kết hợp `src/shared/service-registry.mjs`, cho phép tăng Reserved Concurrency > 1 hoặc quản lý độc lập quota cho nhiều dịch vụ bên thứ ba (`service_id`) mà không gây xung đột token.
- **Phase 3 – Quota Dashboard and Alerts:** Tách riêng thư mục `observability/` (`dashboard.json`, `alarms.yaml`) để mở rộng thành bảng điều khiển trực quan mức tiêu thụ quota theo thời gian thực và cảnh báo qua Amazon SNS khi tỷ lệ lỗi hoặc độ trễ hàng đợi vượt ngưỡng.
- **Research – Comparison of Rate-Limiting Algorithms:** Đóng gói thuật toán điều tiết lưu lượng theo mẫu *Strategy Pattern* trong `src/shared/rate-limiters/`, cho phép bổ sung **Leaky Bucket** và **Sliding Window** để thực nghiệm so sánh `SuccessRate`, `EndToEndLatency` và tỷ lệ lỗi 429 trên cùng kịch bản tải (`tests/load-test.mjs`).

---

## 3. SƠ ĐỒ KIẾN TRÚC HỆ THỐNG VÀ LUỒNG XỬ LÝ

> **Tệp thiết kế Draw.io:** Bộ sơ đồ kiến trúc và tuần tự v1 do sinh viên tự thiết kế bằng bộ icon chuẩn AWS trên Draw.io. Tệp nguồn lưu tại [docs/week1/architecture-v1.drawio.xml](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/docs/week1/architecture-v1.drawio.xml) và [docs/week1/sequence-flow-v1.drawio.xml](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/docs/week1/sequence-flow-v1.drawio.xml); ảnh xuất lưu tại [docs/week1/images/architecture-v1.drawio.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/docs/week1/images/architecture-v1.drawio.png) và [docs/week1/images/sequence-flow-v1.drawio.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/docs/week1/images/sequence-flow-v1.drawio.png).

### 3.1. Sơ đồ kiến trúc tổng thể (System Architecture Diagram)

![Sơ đồ kiến trúc hệ thống v1](https://raw.githubusercontent.com/zzDucKhang/serverless-rate-limit-gateway/main/docs/week1/images/architecture-v1.drawio.png)
*Xem trực tuyến tại: [Mở sơ đồ kiến trúc v1 trên Draw.io](https://viewer.diagrams.net/?layers=1&nav=1#Uhttps%3A%2F%2Fraw.githubusercontent.com%2FzzDucKhang%2Fserverless-rate-limit-gateway%2Fmain%2Fdocs%2Fweek1%2Farchitecture-v1.drawio.xml)*

### 3.2. Sơ đồ tuần tự luồng xử lý ưu tiên, điều tiết & xử lý lỗi (Sequence Diagram)

![Sơ đồ tuần tự luồng xử lý v1](https://raw.githubusercontent.com/zzDucKhang/serverless-rate-limit-gateway/main/docs/week1/images/sequence-flow-v1.drawio.png)
*Xem trực tuyến tại: [Mở sơ đồ sequence v1 trên Draw.io](https://viewer.diagrams.net/?layers=1&nav=1#Uhttps%3A%2F%2Fraw.githubusercontent.com%2FzzDucKhang%2Fserverless-rate-limit-gateway%2Fmain%2Fdocs%2Fweek1%2Fsequence-flow-v1.drawio.xml)*

---

## 4. ĐẶC TẢ KỸ THUẬT: GIAO THỨC TRUYỀN THÔNG & MÔ HÌNH DỮ LIỆU

### 4.1. Đặc tả Hợp đồng Giao tiếp (API & SQS Message Contract)

**Endpoint tiếp nhận (API Gateway):** `POST /v1/dispatch`

**HTTP Headers:**
- `Content-Type: application/json`
- `X-Priority: high | low` (mặc định là `low`)
- `X-Target-Service: default-mock-api` (hỗ trợ mở rộng quản lý quota cho nhiều dịch vụ bên thứ ba ở Phase 2)

**Request Body mẫu từ Client:**

```json
{
  "requestId": "req-20261209-8841",
  "targetEndpoint": "/external/v1/notify",
  "payload": {
    "phone": "+84901234567",
    "otp": "492018"
  }
}
```

**Response phản hồi ngay từ Gateway (202 Accepted):**

```json
{
  "status": "QUEUED",
  "requestId": "req-20261209-8841",
  "serviceId": "default-mock-api",
  "priority": "high",
  "enqueuedAtMs": 1796821200150
}
```

**Cấu trúc bản tin lưu trong SQS:** Bổ sung `enqueuedAtMs` tại Lambda Producer để Lambda Consumer tính chính xác End-to-End Latency tách biệt cho hai nhóm high và low.

### 4.2. Thiết kế bảng DynamoDB & Thuật toán Token Bucket

**Tên bảng dự kiến:** `rate-limit-token-bucket` (Billing mode: On-Demand).

**Khóa chính (Partition Key):** `service_id` (Kiểu String, giá trị mặc định Phase 1: `"default-mock-api"`).

**Cấu trúc Item mẫu trong DynamoDB:**

```json
{
  "service_id": "default-mock-api",
  "capacity": 5,
  "refill_rate": 5,
  "tokens": 4.0,
  "last_refill_ms": 1796821200350
}
```

**Công thức nạp Token & Khóa lạc quan (Optimistic Locking):**

Tại thời điểm $t_{\text{now}}$, Consumer tính lượng token khả dụng:

$$\text{available\_tokens} = \min\left(\text{capacity},\; \text{tokens} + \frac{t_{\text{now}} - \text{last\_refill\_ms}}{1000} \times \text{refill\_rate}\right)$$

Khi $\text{available\_tokens} \ge 1$, Consumer thực hiện lệnh `UpdateItem` trừ đi 1 token kèm điều kiện `ConditionExpression = "last_refill_ms = :expectedTs"` nhằm chống tranh chấp đồng thời (race condition), đảm bảo tốc độ gọi sang Mock API không bao giờ vượt quá 5 requests/giây.

---

## 5. TRIỂN KHAI HẠ TẦNG NỀN TẢNG & KIỂM THỬ LOCAL TUẦN 1

**Môi trường thực hiện:** AWS Academy Learner Lab [197937] (Account ID: `381491897911`) – Region `us-east-1` (N. Virginia) và môi trường Node.js cục bộ.

### 5.1. Kiểm thử Unit Test ở môi trường cục bộ

Chạy bộ kiểm thử tự động viết bằng `node:test` tại `tests/token-bucket.test.mjs`:

```bash
npm test
```

**Kiểm chứng đầy đủ 6 kịch bản (6/6 test cases pass):**

- Token Bucket cho phép burst tối đa 5 requests liên tiếp trong cùng 1 mili-giây và chặn request thứ 6 (`retryAfterMs = 200`).
- Token Bucket tự động nạp thêm 1 token sau mỗi 200ms (5 req/s).
- Token Bucket không vượt quá `capacity = 5` dù chờ thời gian dài.
- Service Registry trả về đúng cấu hình quota 5 req/s cho `default-mock-api`.
- Producer Handler phân loại đúng header `X-Priority` (`high`/`low`), trả về `202 Accepted` và chặn JSON không hợp lệ (`400 Bad Request`).
- Mock API Handler giới hạn cứng 5 req/s và trả về `429 Too Many Requests` khi vượt ngưỡng.

### 5.2. Các bước dựng hạ tầng nền tảng trên AWS Learner Lab (`us-east-1`)

Thực thi tự động qua script `scripts/week1-setup-foundation.ps1`:

1. Xác minh danh tính phiên làm việc: `aws sts get-caller-identity --no-cli-pager`
2. Kiểm tra ARN và các Policy đính kèm LabRole: `aws iam get-role --role-name LabRole --no-cli-pager`
3. Khảo sát Default VPC tại `us-east-1`: `aws ec2 describe-vpcs --filters Name=isDefault,Values=true --no-cli-pager`
4. Khởi tạo S3 Bucket nền tảng (`rate-limit-gateway-24110239-us-east-1`): Bật BlockPublicAccess cả 4 tùy chọn và gắn đầy đủ 2 Tag chuẩn (`Project=rate-limited-api-gateway`, `Owner=24110239-DinhDucKhang`).
5. Kiểm tra số dư Credit: Ghi nhận mức Credit ban đầu trên giao diện AWS Academy Learner Lab.
6. Xác nhận dọn dẹp cuối phiên: Không khởi chạy tài nguyên tính phí theo giờ (EC2, RDS, NAT Gateway, ElastiCache); chỉ giữ S3 Bucket rỗng phục vụ Tuần 2 và đóng phiên an toàn bằng nút End Lab.

### 5.3. Danh mục Bộ ảnh Minh chứng (Screenshots) Tuần 1

| STT | Tệp minh chứng | Dịch vụ / Công cụ | Nội dung xác minh (Account ID, Region `us-east-1`, Thời gian) | Trạng thái |
| :---: | :--- | :--- | :--- | :--- |
| 1 | [`evidence/week1/01_aws_sts_identity.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week1/01_aws_sts_identity.png) | AWS STS / CLI | Xác nhận Account ID `381491897911` và session role `voclabs` | Đã lưu / Chụp thực tế |
| 2 | [`evidence/week1/02a_labrole_detail.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week1/02a_labrole_detail.png) | AWS IAM | Xác nhận thông tin chi tiết và ARN của `LabRole` | Đã lưu / Chụp thực tế |
| 3 | [`evidence/week1/02b_labrole_policies.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week1/02b_labrole_policies.png) | AWS IAM | Xác nhận danh sách các policy đính kèm `LabRole` | Đã lưu / Chụp thực tế |
| 4 | [`evidence/week1/03_default_vpc_check.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week1/03_default_vpc_check.png) | Amazon VPC | Xác nhận Default VPC tại `us-east-1` (giải trình No-VPC cho Lambda) | Đã lưu / Chụp thực tế |
| 5 | [`evidence/week1/04a_s3_bucket_cli.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week1/04a_s3_bucket_cli.png) | Amazon S3 / CLI | Khởi tạo bucket `rate-limit-gateway-24110239-us-east-1`, Block Public Access và Tag qua CLI | Đã lưu / Chụp thực tế |
| 6 | [`evidence/week1/04b_s3_bucket_console.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week1/04b_s3_bucket_console.png) | Amazon S3 / Console | Xác nhận trực quan S3 Bucket, Region `us-east-1` và 2 Tags (`Project`, `Owner`) trên Console | Đã lưu / Chụp thực tế |
| 7 | [`evidence/week1/05_learner_lab_budget.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week1/05_learner_lab_budget.png) | Learner Lab / Billing | Ghi nhận mức Credit ban đầu và chi phí Tuần 1 | Đã lưu / Chụp thực tế |
| 8 | [`evidence/week1/06-npm-test-pass.png`](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week1/06-npm-test-pass.png) | Node.js Test Runner | Kết quả chạy `npm test` (6/6 test cases pass) | Đã lưu / Chụp thực tế |

---

## 6. TỔNG KẾT KẾT QUẢ TUẦN 1 VÀ KẾ HOẠCH TUẦN 2

### 6.1. Đánh giá mức độ hoàn thành Tuần 1

| Hạng mục công việc | Kết quả đạt được | Trạng thái |
| :--- | :--- | :---: |
| Nghiên cứu dịch vụ & quy định Lab | Hoàn thành tổng hợp giới hạn Learner Lab (bao gồm trần 10 concurrent Lambda) và ánh xạ kiến thức Serverless | Hoàn thành |
| Thiết kế kiến trúc & vẽ sơ đồ | Hoàn thiện bộ sơ đồ kiến trúc & tuần tự v1 trên Draw.io (`architecture-v1.drawio.xml`, `sequence-flow-v1.drawio.xml`, `architecture-v1.drawio.png`, `sequence-flow-v1.drawio.png`) | Hoàn thành |
| Đặc tả giao thức & mô hình dữ liệu | Chốt API Contract (`X-Priority`, `X-Target-Service`), cấu trúc SQS + DLQ và bảng DynamoDB Token Bucket | Hoàn thành |
| Khởi tạo Repository & Mã khung | Tổ chức cấu trúc 9 thư mục chuẩn (`src/`, `docs/`, `demo/`, `evidence/`, `logs/`, `infra/`, `observability/`, `scripts/`, `tests/`), chạy pass 6/6 Unit Test | Hoàn thành |
| Dựng hạ tầng nền tảng trên AWS | Khảo sát Default VPC, khởi tạo S3 Bucket tại `us-east-1`, bật Block Public Access, gắn đủ Tag chuẩn, xác minh LabRole | Hoàn thành |

### 6.2. Kế hoạch triển khai Tuần 2 (Core Implementation & Component Testing)

1. **Khởi tạo tài nguyên lõi trên AWS (`us-east-1`):** Tạo bảng DynamoDB `rate-limit-token-bucket`, 2 hàng đợi SQS (`high-priority-queue`, `low-priority-queue`) kèm 2 DLQ, gắn đầy đủ Tag `Project` và `Owner`.
2. **Triển khai các hàm AWS Lambda & API Gateway (áp dụng phân bổ 10 concurrent executions):**
   - Deploy `mock-api` (API Gateway + Lambda, Reserved Concurrency = 1) giới hạn cứng 5 req/s.
   - Deploy `producer` (API Gateway + Lambda) phân luồng High/Low và phát tín hiệu Async Wake-up tới Consumer.
   - Deploy `consumer` (Lambda + EventBridge Scheduler Fallback Sweep 1 phút/lần) với Reserved Concurrency = 1 và thuật toán Token Bucket trên DynamoDB.
3. **Kiểm thử từng thành phần (Component Test):** Kiểm tra khả năng chống vượt ngưỡng 5 req/s (không phát sinh lỗi 429 từ Mock API) và xác minh bản tin High luôn được xử lý trước Low.