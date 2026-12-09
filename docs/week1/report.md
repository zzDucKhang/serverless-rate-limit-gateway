# BÁO CÁO KỸ THUẬT VÀ KẾT QUẢ TRIỂN KHAI – TUẦN 1
## HỆ THỐNG GATEWAY ĐIỀU TIẾT GỌI API BÊN THỨ BA VỚI HÀNG ĐỢI ƯU TIÊN VÀ TOKEN BUCKET (`rate-limited-api-gateway`)

- **Môn học:** Điện toán đám mây (Cloud Computing – Đợt 2, HK1 2026–2027)
- **Nhóm đề tài:** Serverless (Số lượng: 01 thành viên)
- **Sinh viên thực hiện:** Đinh Đức Khang – MSSV: 24110239
- **Giảng viên hướng dẫn (GVHD):** ThS. Huỳnh Xuân Phụng

---

> **Phạm vi báo cáo Tuần 1:** Trong Tuần 1, sinh viên hoàn thiện việc nghiên cứu dịch vụ và giới hạn môi trường AWS Academy Learner Lab, thiết kế kiến trúc tổng thể và vẽ sơ đồ v1, đặc tả hợp đồng giao tiếp (API Contract) & mô hình dữ liệu DynamoDB, khởi tạo khung mã nguồn Node.js (`src/`) kèm Unit Test ở môi trường cục bộ và dựng tài nguyên nền tảng (xác minh LabRole, kiểm tra Default VPC, tạo S3 Bucket và gắn Tag chuẩn) tại Region `us-east-1`. Các dịch vụ lõi gồm Amazon API Gateway, Amazon SQS (High/Low + DLQ), AWS Lambda (Producer/Consumer/Mock API), Amazon DynamoDB và Amazon CloudWatch là **kiến trúc mục tiêu dự kiến triển khai ở Tuần 2–3**.

- **Bảng phân rã công việc Tuần 1:** [docs/week1/tasks.md](tasks.md)
- **Nhật ký công việc Tuần 1 (Appendix A):** [logs/week1.md](../../logs/week1.md)
- **Khai báo sử dụng AI (Appendix B):** [AI_USAGE.md](../../AI_USAGE.md)

---

## 1. TỔNG HỢP GIỚI HẠN & QUY ĐỊNH TRÊN AWS LEARNER LAB

| Tiêu chí / Tài nguyên | Quy định & Giới hạn của AWS Learner Lab | Giải pháp & Áp dụng cho dự án `rate-limited-api-gateway` |
| :--- | :--- | :--- |
| **Budget / Chi phí** | Learner Lab cấp credit cố định cho khóa học; tài khoản sẽ bị vô hiệu hóa nếu cạn credit. | Áp dụng 100% kiến trúc Serverless (pay-per-use), DynamoDB chế độ On-Demand; theo dõi chi phí định kỳ qua Billing Dashboard & Cost Explorer. |
| **Region cho phép** | Chỉ sử dụng `us-east-1` hoặc `us-west-2` theo quy định môn học. | Cố định toàn bộ tài nguyên tại **`us-east-1` (N. Virginia)** để tránh phát sinh phí truyền dữ liệu liên vùng. |
| **Quyền hạn IAM** | Không được phép tạo mới IAM User, Group hoặc Role; sử dụng sẵn **LabRole** và LabInstanceProfile. | Gắn trực tiếp `arn:aws:iam::<ACCOUNT_ID>:role/LabRole` làm Execution Role cho tất cả hàm AWS Lambda. |
| **Quy định Tagging** | Bắt buộc gắn 2 thẻ `Project` và `Owner` cho mọi tài nguyên khởi tạo. | Gắn đồng bộ 2 Tag chuẩn:<br>• `Project: rate-limited-api-gateway`<br>• `Owner: 24110239-DinhDucKhang` |
| **Lambda Concurrency** | Giới hạn **≤ 10 concurrent executions** trên mỗi Region đối với tài khoản Learner Lab. | Cấu hình **Reserved Concurrency = 1** trên Lambda Consumer để khóa cứng luồng rút tin nhắn và kiểm soát tốc độ gọi API, dành 9 concurrency còn lại cho Producer và Mock API. |
| **EC2 & Storage (EBS)** | EC2 nano → large (≤ 9 instances, ≤ 32 vCPU); EBS ≤ 100 GB. | Không sử dụng EC2/EBS; toàn bộ xử lý chạy trên AWS Lambda và lưu trữ trạng thái trên DynamoDB / S3. |
| **Storage (Amazon S3)** | Tên bucket phải duy nhất toàn cầu; bật chặn truy cập công khai. | Đã khởi tạo bucket `rate-limit-gateway-24110239-us-east-1` kèm BlockPublicAccess và bộ Tag chuẩn. |
| **Hạ tầng dưới dạng Mã (IaC)** | Khuyến khích dùng template/script trên Git để tái lập hệ thống. | Chuẩn bị sẵn `infra/template.yaml` (AWS SAM / CloudFormation) và `scripts/` để tự động hóa triển khai và dọn dẹp. |

### 1.1. Khai báo sử dụng AI cho Mục 1
- **Công cụ và model:** Gemini.
- **Phạm vi hỗ trợ:** Tổng hợp danh mục các ràng buộc của AWS Learner Lab từ *Student Guide* và đối chiếu với đặc thù kiến trúc Serverless.
- **Nội dung đã kiểm chứng và chỉnh sửa:** Sinh viên tự đối chiếu với thông số tài khoản AWS Academy Learner Lab [197937] và phân bổ hạn mức 10 concurrent executions cho 3 hàm Lambda.
- **Minh chứng:** [AI_USAGE.md](../../AI_USAGE.md) và [logs/week1.md](../../logs/week1.md).

---

## 2. KIẾN TRÚC DỰ KIẾN, VAI TRÒ DỊCH VỤ & LỘ TRÌNH MỞ RỘNG

Dự án đóng vai trò là một **Outbound Rate-Limiting Gateway Service** nằm trung gian giữa các microservice nội bộ (Client) và API bên thứ ba (Third-Party API bị giới hạn ngưỡng **5 requests/giây**).

### 2.1. Vai trò từng dịch vụ trong kiến trúc mục tiêu

| Dịch vụ AWS | Vai trò trong hệ thống | Trạng thái Tuần 1 |
| :--- | :--- | :---: |
| **Amazon API Gateway** | Tiếp nhận HTTP Request `POST /v1/dispatch` ở tầng Application (Layer 7), đọc header `X-Priority` và `X-Target-Service` rồi chuyển tiếp tới Lambda Producer. | Dự kiến Tuần 2 |
| **AWS Lambda (Producer)** | Kiểm tra hợp lệ payload, gắn dấu thời gian tiếp nhận (`enqueuedAtMs`), định tuyến bản tin vào hàng đợi SQS tương ứng (High hoặc Low) và trả ngay mã `202 Accepted`. | Dự kiến Tuần 2 |
| **Amazon SQS (2 Queues + DLQ)** | Phân tách luồng xử lý bằng 2 Standard Queues (`high-priority-queue` và `low-priority-queue`) để hấp thụ lưu lượng tăng đột biến. Mỗi queue gắn kèm 1 **Dead Letter Queue (DLQ)** với `maxReceiveCount = 3`. | Dự kiến Tuần 2 |
| **Amazon EventBridge Scheduler** | Đóng vai trò **cơ chế đánh thức định kỳ (chu kỳ 1 phút/lần)** để kích hoạt Lambda Consumer chạy phiên rút tin nhắn nền. | Dự kiến Tuần 2 |
| **AWS Lambda (Consumer)** | Khóa cứng **Reserved Concurrency = 1**. Trong mỗi phiên chạy, Consumer tự lặp liên tục (tối đa gần 15 phút) để rút hết bản tin ở hàng đợi High trước khi đọc hàng đợi Low, kiểm tra Token Bucket trên DynamoDB rồi mới gọi Mock API. Nhờ Reserved Concurrency = 1, các lượt kích hoạt kế tiếp của Scheduler khi Consumer đang bận sẽ được AWS chặn lại, đảm bảo không chạy chồng chéo. | Dự kiến Tuần 2 |
| **Amazon DynamoDB** | Lưu trạng thái Token Bucket (`tokens`, `last_refill_ms`, `capacity=5`, `refill_rate=5`) theo khóa `service_id`; sử dụng `ConditionExpression` để cập nhật nguyên tử (atomic). | Dự kiến Tuần 2 |
| **Mock Third-Party API** | Gồm API Gateway + Lambda Mock mô phỏng dịch vụ bên thứ ba với giới hạn cứng **5 req/s**, trả về HTTP `429 Too Many Requests` nếu vượt ngưỡng. | Dự kiến Tuần 2 |
| **Amazon CloudWatch** | Thu thập Logs và **Custom Metrics** (`SuccessRate`, `EndToEndLatency`, `Mock429Count`) để hiển thị trên Dashboard và cảnh báo (`observability/`). | Dự kiến Tuần 3 |
| **Amazon S3** | Lưu trữ gói mã nguồn triển khai Lambda (`.zip`), template IaC và dữ liệu kết quả kiểm thử. | **Đã triển khai** |

### 2.2. Giải trình thiết kế mạng (Sử dụng Default Environment, không gắn VPC riêng)
1. Mặc định, **AWS Lambda** thực thi bên trong môi trường do dịch vụ AWS quản lý (*Lambda service-managed environment*), có sẵn kết nối ra Internet để gọi endpoint của Mock API bên thứ ba và giao tiếp bảo mật qua HTTPS/TLS với SQS, DynamoDB, CloudWatch thông qua quyền của *LabRole*.
2. Nếu gắn Lambda vào Private Subnet của một Customer VPC, Lambda sẽ mất kết nối Internet mặc định và bắt buộc phải triển khai thêm **NAT Gateway** (tính phí theo giờ và lưu lượng), gây rủi ro cạn credit của Learner Lab. Vì vậy, hệ thống chỉ khảo sát Default VPC ở Tuần 1 để nắm cấu trúc mạng và giữ Lambda chạy ở chế độ mặc định (**No VPC**).

### 2.3. Định hướng mở rộng lên Đề tài lớn (*Path to a Large-Scale Special Topic*)
Kiến trúc Phase 1 đã được tổ chức sẵn các điểm mở rộng (extension points) cho các giai đoạn sau:
- **Phase 2 – Distributed Quota across Multiple Consumers:** Thuật toán Token Bucket trong `src/shared/rate-limiters/token-bucket.mjs` đã cài đặt sẵn **Optimistic Locking** (`ConditionExpression = "last_refill_ms = :expectedTs"`) kết hợp `src/shared/service-registry.mjs`, cho phép tăng Reserved Concurrency > 1 hoặc quản lý độc lập quota cho nhiều dịch vụ bên thứ ba (`service_id`) mà không gây xung đột token.
- **Phase 3 – Quota Dashboard and Alerts:** Tách riêng thư mục `observability/` (`dashboard.json`, `alarms.yaml`) để mở rộng thành bảng điều khiển trực quan mức tiêu thụ quota theo thời gian thực và cảnh báo qua Amazon SNS khi tỷ lệ lỗi hoặc độ trễ hàng đợi vượt ngưỡng.
- **Research – Comparison of Rate-Limiting Algorithms:** Đóng gói thuật toán điều tiết lưu lượng theo mẫu *Strategy Pattern* trong `src/shared/rate-limiters/`, cho phép bổ sung **Leaky Bucket** và **Sliding Window** để thực nghiệm so sánh `SuccessRate`, `EndToEndLatency` và tỷ lệ lỗi 429 trên cùng kịch bản tải (`tests/load-test.mjs`).

### 2.4. Khai báo sử dụng AI cho Mục 2
- **Công cụ và model:** Gemini.
- **Phạm vi hỗ trợ:** Gợi ý cơ chế kết hợp EventBridge Scheduler với Reserved Concurrency = 1 trên Lambda Consumer, phân tích trade-off mạng VPC/NAT Gateway và cấu trúc mở rộng cho Phase 2–3.
- **Nội dung đã kiểm chứng và chỉnh sửa:** Sinh viên tự đối chiếu với giáo trình *AWS Academy Cloud Foundations* (Modules 5, 6, 8, 9) và hoàn thiện thiết kế phân tách module trong `src/shared/`.
- **Minh chứng:** [AI_USAGE.md](../../AI_USAGE.md) và [logs/week1.md](../../logs/week1.md).

---

## 3. SƠ ĐỒ KIẾN TRÚC HỆ THỐNG VÀ LUỒNG XỬ LÝ

> **Tệp thiết kế Draw.io:** Tệp nguồn sơ đồ kiến trúc v1 được lưu tại [docs/week1/architecture-v1.drawio](architecture-v1.drawio) và ảnh xuất PNG lưu tại [docs/week1/images/architecture-v1.png](images/architecture-v1.png) (đồng thời đồng bộ bản chính tại [docs/architecture.png](../architecture.png)).

### 3.1. Sơ đồ kiến trúc tổng thể (System Architecture Diagram)

[Sơ đồ kiến trúc hệ thống v1](images/architecture-v1.png)

```mermaid
flowchart LR
    Client["Internal Microservices\n(Client / Load Generator)"] -->|"POST /v1/dispatch\nHeaders: X-Priority, X-Target-Service"| APIGW["Amazon API Gateway\n(REST/HTTP Ingress)"]

    subgraph AWSCloud["AWS Cloud — Region: us-east-1 (AWS Learner Lab | Lambda No-VPC)"]
        APIGW -->|"Invoke"| Producer["AWS Lambda: Producer\n(Validate, Timestamp & Route)"]

        Producer -->|"X-Priority: high"| SQSHigh["Amazon SQS\nhigh-priority-queue"]
        Producer -->|"X-Priority: low"| SQSLow["Amazon SQS\nlow-priority-queue"]

        SQSHigh -.->|"Redrive (maxReceiveCount = 3)"| DLQHigh["Amazon SQS DLQ\nhigh-priority-dlq"]
        SQSLow -.->|"Redrive (maxReceiveCount = 3)"| DLQLow["Amazon SQS DLQ\nlow-priority-dlq"]

        Scheduler["Amazon EventBridge Scheduler\n(Rate: 1 minute)"] -->|"Invoke"| Consumer["AWS Lambda: Consumer\n(Reserved Concurrency = 1)"]

        SQSHigh -->|"1. Poll ưu tiên trước"| Consumer
        SQSLow -->|"2. Poll khi High rỗng"| Consumer

        Consumer <-->|"GetItem & Atomic UpdateItem\n(Optimistic Locking)"| DDB[("Amazon DynamoDB\nrate-limit-token-bucket\n(Capacity: 5 | Refill: 5 req/s)")]

        Consumer -->|"PutMetricData & Logs\n(SuccessRate, Latency, 429)"| CW["Amazon CloudWatch\nMetrics, Dashboard & Alarms"]

        S3["Amazon S3\nrate-limit-gateway-24110239-us-east-1"] -.->|"Deployment Artifacts (.zip) & IaC"| Producer
        S3 -.->|"Deployment Artifacts (.zip) & IaC"| Consumer
        IAM["AWS IAM: LabRole\n(Execution Role)"] -.->|"Permissions (SQS, DDB, CW)"| Producer
        IAM -.->|"Permissions (SQS, DDB, CW)"| Consumer
    end

    Consumer -->|"Forward HTTP POST\n(Throttled <= 5 req/s)"| MockAPI["Mock Third-Party API\n(API Gateway + Lambda Mock)\nHard Quota: 5 req/s"]
```

### 3.2. Sơ đồ tuần tự luồng xử lý ưu tiên & điều tiết (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    participant Client as Internal Service (Client)
    participant APIGW as API Gateway
    participant Prod as Lambda Producer
    participant SQSH as SQS High Queue
    participant SQSL as SQS Low Queue
    participant EB as EventBridge Scheduler
    participant Cons as Lambda Consumer (Concurrency=1)
    participant DDB as DynamoDB (Token Bucket)
    participant Mock as Mock API (Limit 5 req/s)
    participant CW as CloudWatch

    Client->>APIGW: POST /v1/dispatch (X-Priority: high)
    APIGW->>Prod: Invoke event
    Prod->>Prod: Validate payload & gắn enqueuedAtMs
    alt Priority == HIGH
        Prod->>SQSH: SendMessage
    else Priority == LOW
        Prod->>SQSL: SendMessage
    end
    Prod-->>APIGW: 202 Accepted (requestId)
    APIGW-->>Client: 202 Accepted

    EB->>Cons: Trigger định kỳ (1 phút/lần)
    loop Vòng lặp rút tin (tối đa ~15 phút)
        Cons->>SQSH: ReceiveMessage (Ưu tiên tuyệt đối)
        alt Có message trong High Queue
            SQSH-->>Cons: Trả về message High (activeQueue = SQSH)
        else High Queue rỗng
            Cons->>SQSL: ReceiveMessage (Fallback)
            SQSL-->>Cons: Trả về message Low (activeQueue = SQSL)
        end

        Cons->>DDB: GetItem & Conditional UpdateItem (-1 token)
        alt Còn token (tokens >= 1)
            DDB-->>Cons: Cập nhật thành công
            Cons->>Mock: Gọi HTTP POST tới API đích
            Mock-->>Cons: 200 OK
            Cons->>SQSH: DeleteMessage khỏi activeQueue (SQSH hoặc SQSL)
            Cons->>CW: Ghi metrics (SuccessRate, Latency, Priority)
        else Hết token (tokens < 1)
            DDB-->>Cons: Từ chối trừ token
            Cons->>Cons: Sleep chờ nạp token (<= 250ms) và thử lại
        end
    end
```

### 3.3. Khai báo sử dụng AI cho Mục 3
- **Công cụ và model:** Gemini.
- **Phạm vi hỗ trợ:** Phác thảo cú pháp sơ đồ Mermaid Flowchart và Sequence Diagram.
- **Nội dung đã kiểm chứng và chỉnh sửa:** Sinh viên tự vẽ lại sơ đồ bằng bộ icon chuẩn AWS trên Draw.io, bổ sung tác nhân EventBridge Scheduler, sửa bước `DeleteMessage` theo đúng hàng đợi đang xử lý (`activeQueue`) và phân tách rõ trạng thái Tuần 1 với Tuần 2–3.
- **Minh chứng:** [AI_USAGE.md](../../AI_USAGE.md) và [logs/week1.md](../../logs/week1.md).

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

**Response phản hồi ngay từ Gateway (`202 Accepted`):**

```json
{
  "status": "QUEUED",
  "requestId": "req-20261209-8841",
  "serviceId": "default-mock-api",
  "priority": "high",
  "enqueuedAtMs": 1796821200150
}
```

Cấu trúc bản tin lưu trong SQS: Bổ sung `enqueuedAtMs` tại Lambda Producer để Lambda Consumer tính chính xác End-to-End Latency tách biệt cho hai nhóm `high` và `low`.

### 4.2. Thiết kế bảng DynamoDB & Thuật toán Token Bucket

- **Tên bảng dự kiến:** `rate-limit-token-bucket` (Billing mode: `On-Demand`).
- **Khóa chính (Partition Key):** `service_id` (Kiểu `String`, giá trị mặc định Phase 1: `"default-mock-api"`).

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

Khi $\text{available\_tokens} \ge 1$, Consumer thực hiện lệnh `UpdateItem` trừ đi `1` token kèm điều kiện `ConditionExpression = "last_refill_ms = :expectedTs"` nhằm chống tranh chấp đồng thời (race condition), đảm bảo tốc độ gọi sang Mock API không bao giờ vượt quá 5 requests/giây.

### 4.3. Khai báo sử dụng AI cho Mục 4
- **Công cụ và model:** Gemini.
- **Phạm vi hỗ trợ:** Gợi ý cấu trúc JSON envelope cho SQS message và cơ chế `ConditionExpression` chống race condition trên DynamoDB.
- **Nội dung đã kiểm chứng và chỉnh sửa:** Sinh viên kiểm chứng công thức nạp token liên tục theo mili-giây và viết bộ Unit Test kiểm tra tại `tests/token-bucket.test.mjs`.
- **Minh chứng:** [AI_USAGE.md](../../AI_USAGE.md) và [logs/week1.md](../../logs/week1.md).

---

## 5. TRIỂN KHAI HẠ TẦNG NỀN TẢNG & KIỂM THỬ LOCAL TUẦN 1

**Môi trường thực hiện:** AWS Academy Learner Lab `[197937]` – Region `us-east-1` (N. Virginia) và môi trường Node.js cục bộ.

### 5.1. Kiểm thử Unit Test thuật toán Token Bucket ở môi trường cục bộ

Chạy bộ kiểm thử tự động viết bằng `node:test` tại `tests/token-bucket.test.mjs`:

```bash
npm test
```

Kiểm chứng 3 kịch bản: (1) Cho phép burst tối đa 5 requests liên tiếp trong cùng 1 mili-giây và chặn request thứ 6 (`retryAfterMs = 200`); (2) Tự động nạp thêm 1 token sau mỗi 200ms (`5 req/s`); (3) Truy xuất đúng cấu hình quota từ `service-registry.mjs`.

### 5.2. Các bước dựng hạ tầng nền tảng trên AWS Learner Lab (`us-east-1`)

Thực thi tự động qua script `scripts/week1-setup-foundation.ps1`:

1. Xác minh danh tính phiên làm việc: `aws sts get-caller-identity --no-cli-pager`
2. Kiểm tra ARN và các Policy đính kèm `LabRole`: `aws iam get-role --role-name LabRole --no-cli-pager`
3. Khảo sát Default VPC tại `us-east-1`: `aws ec2 describe-vpcs --filters Name=isDefault,Values=true --no-cli-pager`
4. Khởi tạo S3 Bucket nền tảng (`rate-limit-gateway-24110239-us-east-1`): Bật `BlockPublicAccess` cả 4 tùy chọn và gắn đầy đủ 2 Tag chuẩn (`Project=rate-limited-api-gateway`, `Owner=24110239-DinhDucKhang`).
5. Kiểm tra số dư Credit: Ghi nhận mức Credit ban đầu trên giao diện AWS Academy Learner Lab.

### 5.3. Danh mục Bộ ảnh Minh chứng (Screenshots) Tuần 1

| STT | Tên tệp ảnh | Dịch vụ / Công cụ | Nội dung xác minh (Account ID, Region us-east-1, Thời gian) | Trạng thái |
| :---: | :--- | :--- | :--- | :--- |
| 1 | `evidence/week1/01_aws_sts_identity.png` | AWS STS / CLI | Xác nhận Account ID và session role `voclabs` | Đã lưu / Chụp thực tế |
| 2 | `evidence/week1/02_labrole_policies.png` | AWS IAM | Xác nhận `LabRole` tồn tại và các policy đính kèm | Đã lưu / Chụp thực tế |
| 3 | `evidence/week1/03_default_vpc_check.png` | Amazon VPC | Xác nhận Default VPC tại `us-east-1` (giải trình No-VPC cho Lambda) | Đã lưu / Chụp thực tế |
| 4 | `evidence/week1/04_s3_bucket_tags.png` | Amazon S3 | Bucket `rate-limit-gateway-24110239-us-east-1`, Block Public Access & 2 Tags (`Project`, `Owner`) | Đã lưu / Chụp thực tế |
| 5 | `evidence/week1/05_learner_lab_budget.png` | Learner Lab / Billing | Ghi nhận mức Credit ban đầu và chi phí Tuần 1 | Đã lưu / Chụp thực tế |
| 6 | `evidence/week1/06_local_unit_test.png` | Node.js Test Runner | Kết quả chạy `npm test` (3/3 test cases pass) | Đã lưu / Chụp thực tế |

### 5.4. Khai báo sử dụng AI cho Mục 5
- **Công cụ và model:** Gemini.
- **Phạm vi hỗ trợ:** Soạn thảo script PowerShell `week1-setup-foundation.ps1` và mã kiểm thử `token-bucket.test.mjs`.
- **Nội dung đã kiểm chứng và chỉnh sửa:** Sinh viên trực tiếp thực thi script trên máy cá nhân và tài khoản AWS Learner Lab, sau đó lưu ảnh chụp màn hình vào thư mục `evidence/week1/`.
- **Minh chứng:** [AI_USAGE.md](../../AI_USAGE.md) và [logs/week1.md](../../logs/week1.md).

---

## 6. TỔNG KẾT KẾT QUẢ TUẦN 1 VÀ KẾ HOẠCH TUẦN 2

### 6.1. Đánh giá mức độ hoàn thành Tuần 1

| Hạng mục công việc | Kết quả đạt được | Trạng thái |
| :--- | :--- | :---: |
| Nghiên cứu dịch vụ & quy định Lab | Hoàn thành tổng hợp giới hạn Learner Lab (bao gồm trần 10 concurrent Lambda) và ánh xạ kiến thức Serverless | Hoàn thành |
| Thiết kế kiến trúc & vẽ sơ đồ | Hoàn thiện sơ đồ kiến trúc v1 (`docs/week1/architecture-v1.drawio`, `docs/week1/images/architecture-v1.png`) và Sequence Diagram | Hoàn thành |
| Đặc tả giao thức & mô hình dữ liệu | Chốt API Contract (`X-Priority`, `X-Target-Service`), cấu trúc SQS + DLQ và bảng DynamoDB Token Bucket | Hoàn thành |
| Khởi tạo Repository & Mã khung | Tổ chức cấu trúc 9 thư mục chuẩn (`src/`, `docs/`, `demo/`, `evidence/`, `logs/`, `infra/`, `observability/`, `scripts/`, `tests/`), chạy pass Unit Test | Hoàn thành |
| Dựng hạ tầng nền tảng trên AWS | Khảo sát Default VPC, khởi tạo S3 Bucket tại `us-east-1`, bật Block Public Access, gắn đủ Tag chuẩn, xác minh `LabRole` | Hoàn thành |

### 6.2. Kế hoạch triển khai Tuần 2 (Core Implementation & Component Testing)

1. **Khởi tạo tài nguyên lõi trên AWS (`us-east-1`):** Tạo bảng DynamoDB `rate-limit-token-bucket`, 2 hàng đợi SQS (`high-priority-queue`, `low-priority-queue`) kèm 2 DLQ, gắn đầy đủ Tag `Project` và `Owner`.
2. **Triển khai các hàm AWS Lambda & API Gateway:**
   - Deploy `mock-api` (API Gateway + Lambda) giới hạn 5 req/s.
   - Deploy `producer` (API Gateway + Lambda) phân luồng High/Low.
   - Deploy `consumer` (Lambda + EventBridge Scheduler) với `Reserved Concurrency = 1` và thuật toán Token Bucket trên DynamoDB.
3. **Kiểm thử từng thành phần (Component Test):** Kiểm tra khả năng chống vượt ngưỡng 5 req/s (không phát sinh lỗi `429` từ Mock API) và xác minh bản tin `High` luôn được xử lý trước `Low`.
