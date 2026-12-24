# BÁO CÁO KỸ THUẬT VÀ KẾT QUẢ TRIỂN KHAI – TUẦN 3

## HỆ THỐNG GATEWAY ĐIỀU TIẾT GỌI API BÊN THỨ BA VỚI HÀNG ĐỢI ƯU TIÊN VÀ TOKEN BUCKET (`rate-limited-api-gateway`)

* **Môn học:** Điện toán đám mây (Cloud Computing – Đợt 2, HK1 2026–2027)
* **Nhóm đề tài:** Serverless (Số lượng: 01 thành viên)
* **Sinh viên thực hiện:** Đinh Đức Khang – MSSV: `24110239`
* **Giảng viên hướng dẫn (GVHD):** TS. Huỳnh Xuân Phụng

### Tóm tắt báo cáo công việc Tuần 3

| Hạng mục | Nội dung chi tiết |
| :--- | :--- |
| **Nhiệm vụ Tuần 3** | Nâng cấp sơ đồ **Architecture v3 & Sequence Flow v3**, đồng bộ mã nguồn v2 lên **v3**, sửa các lỗi biên & bảo mật, kích hoạt `REQUIRE_API_KEY=true` + `RequestValidator`, siết chính sách HTTPS-only (`SQS`, `SNS`, `S3`), hoàn thiện giám sát (`SNS Email Confirmed`, `CloudWatch Alarms`, `Dashboard v3`, `X-Ray`, `CloudTrail`), gắn tag đầy đủ cho Alarms & Dashboard và kiểm thử tích hợp end-to-end trên AWS Learner Lab. |
| **Thời gian thực hiện** | Từ ngày `21/12/2026` đến ngày `24/12/2026` (Tổng thời lượng: **14.0 giờ** ≥ 8.0 giờ/tuần; lũy kế 3 tuần: **43.5 giờ**). |
| **Môi trường AWS** | AWS Academy Learner Lab `[197937]` — Account ID: `381491897911` — Region: `us-east-1` — Role: `LabRole`. |
| **Trạng thái Tuần 3** | **Hoàn thành** (Đã hoàn thành triển khai stack CloudFormation **`45` tài nguyên** khi bật `AlertEmail`, `UPDATE_COMPLETE`, pass **`16/16` Unit Test**, pass **`6/6` kịch bản Integration Test** gồm `Test 0` → `Test 5`, xác nhận SNS `Confirmed` và nhận đủ 2 email cảnh báo thật, bổ sung đầy đủ ảnh `RC/ESM` bù ảnh `#07` Tuần 2, lưu đủ **`22/22` ảnh minh chứng** tại `evidence/week3/` và dọn sạch tài nguyên; chi phí cuối Tuần 3: **`$0.1 / $50`**). |
| **Mã nguồn dự án** | <https://github.com/zzDucKhang/serverless-rate-limit-gateway> |

---

> **Phạm vi báo cáo Tuần 3:** Trong Tuần 3, hệ thống được hoàn thiện về **tích hợp đầu-cuối (Integration), bảo mật (Security), giám sát cảnh báo (Monitoring) và tự động hóa IaC**. Toàn bộ bản Tuần 2 (được GVHD duyệt tại commit `f59e02fc`) được giữ nguyên làm mốc lịch sử đối chiếu; các nâng cấp được thực hiện trên bộ sơ đồ `docs/week3/*-v3`, mã nguồn `src/`, hạ tầng `infra/template.yaml`, kiểm thử `tests/week3-integration-test.mjs` và bộ minh chứng `evidence/week3/`.

* **Bảng phân rã công việc Tuần 3:** [docs/week3/tasks.md](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/docs/week3/tasks.md)
* **Nhật ký công việc Tuần 3 (Appendix A):** [logs/week3.md](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/logs/week3.md)
* **Khai báo sử dụng AI (Appendix B):** [AI_USAGE.md](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/AI_USAGE.md)

---

## 1. NÂNG CẤP KIẾN TRÚC & SƠ ĐỒ TỪ v2.1 LÊN v3

### 1.1. Bảng đối chiếu thay đổi giữa Tuần 2 (v2.1) và Tuần 3 (v3)

| Hạng mục / Cơ chế | Phiên bản Tuần 2 (v2.1) | Phiên bản Tuần 3 (v3) | Lợi ích kỹ thuật & Khắc phục góp ý GVHD |
| :--- | :--- | :--- | :--- |
| **Bảo mật Ingress & Mock API Gateway** | `RequireIngressApiKey = false` (`IngressDeploymentOpen`); chưa có Request Validator; Mock HTTP API v2 chưa cấu hình throttling | **`RequireIngressApiKey = true`** (`IngressDeploymentV3Secured`), thêm **`IngressRequestModel`** (`DispatchRequestModel`, JSON Schema draft-04) + **`IngressRequestValidator`** (`rlg-dispatch-body-validator`); phân tầng throttling **Stage `40 rps` / Burst `80`**, **Usage Plan `20 rps` / Burst `40`**, và **Mock HTTP API v2 `$default` `10 rps` / Burst `20`** | Chặn thiếu/sai `x-api-key` ngay tại tầng biên với **`403 Forbidden`** và body sai schema với **`400 Invalid request body`** trước khi invoke Lambda; bảo vệ lớp Mock API khỏi đột biến tải ngoài luồng |
| **Chính sách truyền tải & Vòng đời S3** | Đã bật SSE-SQS, Versioning & SSE-S3 nhưng chưa có resource policy chặn HTTP và chưa có Lifecycle rule | Bổ sung **`4` resource `AWS::SQS::QueuePolicy`** riêng cho cả 2 main queue + 2 DLQ (`DenyInsecureTransport`), **`AWS::SNS::TopicPolicy`** (`AllowCloudWatchAlarmsPublish` theo `SourceAccount` + `DenyInsecureTransport`), **S3 Bucket Policy HTTPS-only**, và **Lifecycle rule `CleanupOldBuildVersions`** (`builds/`, `NoncurrentDays: 30`) | Chặn hoàn toàn kết nối không mã hóa HTTP, ngăn giả mạo Publish vào SNS Topic, tự động dọn phiên bản `.zip` cũ để tối ưu chi phí |
| **Quản lý Secret & SSM Cache** | `ssm-cache.mjs` cache không giới hạn TTL; Mock API so sánh chuỗi thông thường | **`SSM_CACHE_TTL_MS = 300000` (5 phút)** + **in-flight deduplication** + **`forceRefresh`** khi Consumer gặp `401/403` + biến đếm **`cacheEpoch`** chống ghi đè race condition; Mock API dùng **`crypto.timingSafeEqual`** | Hỗ trợ xoay vòng khóa an toàn, giảm tải gọi SSM API và chống tấn công dò thời gian (timing attack) |
| **Độ tin cậy, Circuit Breaker & Producer** | CB mở ngay khi gặp lỗi `5xx`/timeout; chưa hỗ trợ `Idempotency-Key` header; chưa sắp xếp batch theo thời điểm vào hàng đợi | CB tách riêng: **`429`** ngắt ngay theo `Retry-After` (hỗ trợ số giây & HTTP-date, clamp **`250–30000ms`**); **`5xx`/timeout** mở mạch khi **`consecutive_5xx >= 3`**. Producer hỗ trợ **`Idempotency-Key`**, duy trì chặn payload **`> 256 KB`**, kiểm tra kiểu/độ dài `requestId` (`1–128`) & `ttlSeconds` (`1–86400`). Consumer sắp xếp batch theo **`enqueuedAtMs ASC`** | Giảm false-positive khi upstream chỉ lỗi lẻ tẻ 1 lần; tránh head-of-line blocking trong batch; chuẩn hóa khóa chống trùng lặp từ phía client |
| **Đồng bộ Mock API & Giám sát** | Sơ đồ v2 chưa tách node `rlg-mock-api`; 2 DLQ Alarm dùng `Statistic: Sum`; 3 Alarms & Dashboard chưa gắn tag; Success Rate dễ hiển thị sai khi rỗng traffic; thiếu `IntegrationLatency` & `OldestAge` | Sơ đồ v3 tách rõ **`rlg-mock-third-party-api` (HTTP API v2)** và **`rlg-mock-api` (Lambda)**, bổ sung node **`AWS CloudTrail (Event History)`** & **`AWS X-Ray`**, chuẩn hóa các bước **`7c` (Early Exit)**, **`11c'` (Retry sau `forceRefresh`)** và **`12` (`Promise.allSettled`)**; đổi 2 DLQ Alarm sang **`Statistic: Maximum`**; gắn **`Tags`** trực tiếp lên cả **3 Alarms & Dashboard**; sửa Metric Math **Success Rate** (bỏ qua khi không có traffic); thêm **`IntegrationLatency`** & **`ApproximateAgeOfOldestMessage`**; tách `Mock429Count` không dimension (`[[]]`) ở Mock API khỏi dimension `[["Class"]]` ở Consumer | Khớp kiến trúc triển khai thực tế; đo đúng số lượng tin đang hiển thị trong DLQ; không báo `100%` giả khi hệ thống rảnh và không đếm trùng `Mock429Count` trên Alarm |
| **Tham số hóa IaC & Số lượng tài nguyên** | `37` tài nguyên triển khai (`22` có tag); ít tham số cấu hình | Tham số hóa `EnvPrefix`, `SsmCacheTtlMs`, `Cb5xxThreshold`, `AlertEmail`, `EnableApiAccessLog`; xuất đủ **`6` Outputs** (thêm URL 2 DLQ); triển khai **`44`** tài nguyên mặc định / **`45`** khi bật `AlertEmail` (thực tế Tuần 3, **`26` có tag**) / **`46`** khi bật thêm `EnableApiAccessLog` | Linh hoạt tái triển khai, đáp ứng đầy đủ chính sách bảo mật & cảnh báo của GVHD trong 1 stack duy nhất |

### 1.2. Các điểm nâng cấp trên bộ sơ đồ v3

* **Tệp sơ đồ trên GitHub:**
  * System Architecture v3: [architecture-v3.drawio.xml](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/docs/week3/architecture-v3.drawio.xml) | [Ảnh PNG (architecture-v3)](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/docs/week3/images/architecture-v3.drawio.png)
  * Sequence Flow v3: [sequence-flow-v3.drawio.xml](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/docs/week3/sequence-flow-v3.drawio.xml) | [Ảnh PNG (sequence-flow-v3)](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/docs/week3/images/sequence-flow-v3.drawio.png)
* **Những thay đổi chính trên `architecture-v3`:**
  1. Tách riêng cụm **Simulated External System** thành 3 thành phần: `Mock HTTP API (v2)` (`rlg-mock-third-party-api`, pass-through X-Ray, throttle `10 rps / Burst 20`), `Lambda: rlg-mock-api` (`RC=2`, stateless, nhãn `Validate X-Mock-Api-Key (401)` — cơ chế `timingSafeEqual` được cài đặt trực tiếp trong `src/mock-api/index.mjs`) và bảng `mock-api-rate-window` (PK `second_epoch`, TTL `300s`).
  2. Bổ sung 2 khối cross-cutting: **`AWS X-Ray`** (Active trên REST API + 4 Lambdas, pass-through trên HTTP API, không cài SDK subsegments) và **`AWS CloudTrail (Event History)`** (90 ngày management events, audit `STS AssumedRole`; ghi rõ giới hạn Lab *no CloudWatch Logs*).
  3. Cập nhật nhãn bảo mật: `API Key + Usage Plan (Client ID, not Auth)`, `x-api-key`, `ReqValidator`, `HTTPS-only QueuePolicy`, `SSM SecureString (TTL 5m, in-flight dedup)`, `SNS Policy (CW+HTTPS)`, `S3 HTTPS-only + Lifecycle`, và `Tags: Project & Owner (incl. Alarms & Dashboard)`.
  4. Làm rõ ghi chú kỹ thuật: `ReceiveMessageWaitTimeSeconds=10s` áp dụng cho SDK caller trực tiếp (ESM tự quản lý polling `20s`), `deploy.sh` là scripted CLI (không phải CI/CD), và `DLQ Alarm` dùng `Statistic: Maximum`.
* **Những thay đổi chính trên `sequence-flow-v3`:**
  1. Chia rõ **3 phase**: *Phase 1 (Ingress & Priority Routing, bước 1–4b)*, *Phase 2 (SQS ESM Poll, SSM Cache & Token Acquisition, bước 5a–7b)*, và *Phase 3 (Async Pipelined Call, Response Handling & Early Exit, bước 7a–11d, 7c)*.
  2. Thêm bước **`1b`** (API Gateway chặn sai `x-api-key -> 403`, vượt throttle `-> 429`), bước **`5c`** (nạp SSM cache trước vòng lặp batch), bước **`6.0`** (sort batch theo `enqueuedAtMs ASC` chống head-of-line blocking), bước **`7c`** (Early Exit khi `remainingTime <= 8000ms` safety margin), và nhánh **`9c–11c'`** (xử lý `401/403` bằng `forceRefresh` SSM cache và retry 1 lần, không đánh dấu `DROPPED_4xx` nếu vẫn lỗi auth).
  3. Bổ sung bước **`12`** (`await Promise.allSettled(inFlightPromises)`) và **`13`** (`CloudWatch Alarms → SNS → Email Confirmed`).

---

## 2. ĐỒNG BỘ MÃ NGUỒN v3 & CÁC LỖI KỸ THUẬT ĐÃ SỬA

Toàn bộ mã nguồn được kiểm tra cú pháp bằng `npm run lint:syntax` và kiểm chứng tự động bằng bộ Unit Test mở rộng từ `11` lên **`16/16` kịch bản pass** (`npm test`, `139.64ms` trên bản build **`gateway-v3-db9f61d69abc.zip`**).

| Tệp mã nguồn | Nâng cấp từ v2 lên v3 & Lỗi biên đã xử lý | Giải pháp kỹ thuật áp dụng trong v3 |
| :--- | :--- | :--- |
| **`src/producer/index.mjs`** | Chuẩn hóa lớp Ingress ở tầng ứng dụng: hỗ trợ header `Idempotency-Key`, kiểm tra đầu vào chặt chẽ hơn và duy trì giới hạn kích thước bản tin SQS. | Ưu tiên khóa từ `Idempotency-Key` / `requestId`, kiểm tra kiểu chuỗi (`1–128` ký tự), giới hạn `ttlSeconds` (`1–86400`), duy trì chặn payload vượt **`256 KB`** (`400`) và trả về `202 Accepted` kèm `expiresAtMs`. |
| **`src/consumer/index.mjs`** | (1) Sắp xếp batch theo thời điểm vào hàng đợi; kiểm tra `ttl_epoch <= nowSec` & `res.Failed` khi đổi visibility. (2) Lỗi mạng/throttle tại `tryAcquireTokenFromDynamoDB()` sau khi đã `claimIdempotency()` có thể thoát khỏi `handler`, bỏ qua `Promise.allSettled` và treo lock `IN_FLIGHT` 60s. (3) Nhánh `401/403` nếu lỗi lúc gọi SSM `forceRefresh` có thể cộng nhầm vào `consecutive_5xx` hoặc sát timeout `30s`. (4) Thiếu `MOCK_API_URL` hoặc `catch {}` im lặng gây khó truy vết. | Thêm `sortAndParseRecords` theo `enqueuedAtMs ASC`; bọc `try/catch` từng message trong batch để nhả lock, postpone visibility `5s`, đẩy vào `batchItemFailures` rồi `break` nhưng vẫn chạy `Promise.allSettled`; cô lập khối `getMockApiKey({ forceRefresh: true })` khỏi `recordUpstreamFailureInDynamoDB` kèm guard `getRemainingMs() > 4500`; ghi `MISSING_MOCK_API_URL` & `throw Error` khi thiếu URL; đổi `catch {}` im lặng sang `console.warn`. |
| **`src/mock-api/index.mjs`** | So sánh API key theo chuỗi thông thường dễ lộ timing side-channel; JSON lỗi có thể chạm vào DynamoDB trước khi bị từ chối. | Kiểm tra `X-Mock-Api-Key` bằng **`crypto.timingSafeEqual`** (`401`) và parse/validate JSON (`400`) trước khi gọi `UpdateItem` lên `mock-api-rate-window`. |
| **`src/shared/ssm-cache.mjs`** | Bản v2 cache không có TTL; khi bổ sung `forceRefresh`, request non-force (`P1`) kết thúc sau `forceRefresh` (`P2`) có thể ghi đè key cũ vào cache. | Áp dụng `SSM_CACHE_TTL_MS = 300000` (5 phút), in-flight deduplication và biến đếm **`cacheEpoch`**; nếu `cacheEpoch !== startEpoch` khi `P1` xong thì không ghi đè cache và trả `cachedApiKey \|\| value`; khối `finally` chỉ reset `inFlightPromise` khi khớp `fetchPromise`. |
| **`src/shared/rate-limiters/token-bucket.mjs`** | (1) Cần xử lý đầy đủ định dạng `Retry-After` trong Circuit Breaker (`recordUpstreamFailureInDynamoDB`). (2) Clock skew lùi giữa 2 container Lambda có thể làm `nowSec < windowSec` và reset nhầm `windowUsed` về `0`. | Bổ sung **`parseRetryAfterMs`** (hỗ trợ số giây & HTTP-date, clamp `250–30000ms`, được `recordUpstreamFailureInDynamoDB` gọi bên trong) và **`effectiveNowMs = Math.max(nowMs, state.lastRefillMs ?? nowMs)`** để tính `nowSec`, `msInSec`, `elapsedMs`, `nextLastRefillMs`, `nextLastHighTs`. |
| **`src/shared/metrics.mjs`** | Nếu bản tin bơm tay vào SQS thiếu `enqueuedAtMs`, `EndToEndLatency` xuất `null` trong JSON EMF. | Chuẩn hóa thành `Number.isFinite(latencyMs) ? Math.max(0, Math.round(latencyMs)) : 0`. |
| **`tests/token-bucket.test.mjs` & `tests/week3-integration-test.mjs`** | Cần phủ thêm kiểm thử cho `Idempotency-Key`, `parseRetryAfterMs`, `ssm-cache`, `sortAndParseRecords`, `mock-api`; ở integration test, Test 0 cần phân biệt `400` từ API GW vs Producer, Test 4 cần chống nhiễu DLQ cũ, Test 5 gửi `LOW` trước `HIGH` khiến `LOW` dễ lọt sớm dưới dạng `NORMAL_LOW` (`~3–5s`, chưa đạt `15s`). | Mở rộng Unit Test từ `11` lên **`16` test**; bổ sung banner định danh phiên (`Account`, `Region`, `Time`, `Principal`), assert `badSchema.body?.message === "Invalid request body"` ở Test 0, in `epochs=[...]` ở Test 1, gửi trùng `Idempotency-Key` ở Test 2, poll `DROPPED_400` và so sánh `dlqCount > initialDlqCount` ở Test 4, và **preload 10 tin `HIGH`** + đợi `last_high_ts` cập nhật trước khi gửi `LOW` + assert `lowWaitMs >= 15000` ở Test 5 (tổng `115` tin `HIGH`). |

---

## 3. BẢO MẬT, MÔ HÌNH TRÁCH NHIỆM CHUNG & TUÂN THỦ LEARNER LAB

### 3.1. Bảng phân chia trách nhiệm (Shared Responsibility Model)

| Lớp bảo mật | AWS chịu trách nhiệm | Sinh viên chịu trách nhiệm (trong dự án) |
| :--- | :--- | :--- |
| **Hạ tầng vật lý & dịch vụ quản lý** | Datacenter, mạng lõi, phần cứng, OS/patching của Lambda (`nodejs22.x`), DynamoDB, SQS, API Gateway, SNS, CloudTrail | Chọn Region hợp lệ (`us-east-1`), theo dõi trạng thái dịch vụ và giới hạn tài nguyên Lab |
| **Truyền tải & Mã hóa dữ liệu** | Cung cấp TLS 1.2+ mặc định trên endpoint `execute-api`, hỗ trợ SSE-SQS, SSE-S3 và KMS mặc định (`alias/aws/ssm`) | Gắn `DenyInsecureTransport` trên **4 SQS**, **SNS**, **S3**; bật Versioning + SSE-S3 (`AES256`) + Lifecycle `30d`; lưu API Key trong SSM `SecureString` |
| **Định danh & Kiểm soát truy cập** | Cung cấp AWS STS và `LabRole` có sẵn | Không tạo IAM User/Role mới; bật `x-api-key` + `RequestValidator` ở Ingress; xác thực `X-Mock-Api-Key` bằng `timingSafeEqual`; không commit secret lên Git |
| **Mã nguồn & Giám sát** | Hạ tầng CloudWatch Logs/Metrics/Alarms và CloudTrail Event History | Validate input (`400`), Idempotency (`24h`), Circuit Breaker, log không chứa secret, Retention `7 ngày`, xác nhận SNS Email và dọn dẹp stack cuối phiên |

### 3.2. Phân tích IAM Production, `TLS_1_0` / ACM, AWS STS & Giới hạn Lab

* **Đề xuất IAM Least-Privilege cho Production (thay thế `LabRole` dùng chung):** Khi rời môi trường Learner Lab, cần tách thành **4 Execution Role riêng biệt** (cả 4 role đều có quyền ghi log tối thiểu `logs:CreateLogStream`, `logs:PutLogEvents` trên đúng Log Group tương ứng và quyền X-Ray `xray:PutTraceSegments`, `xray:PutTelemetryRecords` do `TracingConfig: Active` bật trên cả 4 hàm):
  1. `rlg-producer-role`: chỉ `sqs:SendMessage` trên 2 queue chính (`rlg-high-priority-queue`, `rlg-low-priority-queue`) + quyền Logs/X-Ray tối thiểu.
  2. `rlg-consumer-high-role` / `rlg-consumer-low-role`: chỉ `sqs:ReceiveMessage`, `sqs:DeleteMessage`, `sqs:ChangeMessageVisibility`, `sqs:GetQueueAttributes` (cần cho SQS Event Source Mapping) trên đúng queue tương ứng; `dynamodb:GetItem`, `dynamodb:PutItem`, `dynamodb:UpdateItem` trên `rate-limit-token-bucket` (không dùng `DeleteItem`); `dynamodb:PutItem`, `dynamodb:UpdateItem`, `dynamodb:DeleteItem` trên `gateway-idempotency` (runtime không dùng `GetItem`, chỉ script test mới gọi `get-item`); `ssm:GetParameter` trên đúng `/rate-limit-gateway/mock-api-key` + quyền Logs/X-Ray tối thiểu.
  3. `rlg-mock-api-role`: chỉ `dynamodb:UpdateItem` trên `mock-api-rate-window` và `ssm:GetParameter` trên `/rate-limit-gateway/mock-api-key` + quyền Logs/X-Ray tối thiểu.
* **Lưu ý `TLS_1_0` vs ACM/Custom Domain:** Endpoint mặc định `*.execute-api.us-east-1.amazonaws.com` dùng chính sách TLS do AWS quản lý; muốn ép cứng `TLS_1_2` tối thiểu cho REST API cần gắn Custom Domain Name kèm chứng chỉ ACM — không khả thi trong Learner Lab do quy định *Route 53 – no domain registration*.
* **Vai trò AWS STS & CloudTrail trên Learner Lab:** Toàn bộ thao tác CLI và Console đều đi qua temporary credentials do AWS STS cấp dưới role **`arn:aws:sts::381491897911:assumed-role/voclabs/user5732113=24110239@student.hcmute.edu.vn`**, và các hàm Lambda giả định `LabRole`. Theo giới hạn Learner Lab (*CloudTrail – no CloudWatch Logs*), dự án sử dụng **CloudTrail Event History** (90 ngày management events, xem ảnh `11`) thay vì tạo Trail đẩy sang CloudWatch Logs.
* **Lưu ý `API Key`:** Trong kiến trúc REST API, `x-api-key` + Usage Plan đóng vai trò **định danh client & giới hạn lưu lượng (throttling)**, không thay thế cơ chế xác thực/phân quyền đầy đủ (ở production nên nâng cấp lên **IAM SigV4** hoặc **JWT/Cognito Authorizer**).

---

## 4. KẾT QUẢ TRIỂN KHAI & KIỂM THỬ TÍCH HỢP TRÊN AWS (`us-east-1`)

### 4.1. Triển khai Stack v3 qua `scripts/deploy.sh`

* Gói mã nguồn: **`s3://rate-limit-gateway-24110239-us-east-1/builds/gateway-v3-db9f61d69abc.zip`** (`16/16` Unit Test pass trong `139.64ms`, `Template hop le.`).
* Trạng thái CloudFormation: `rate-limited-api-gateway-stack` đạt **`UPDATE_COMPLETE`** sau bản cập nhật vá lỗi biên `src/`, gồm **`45` tài nguyên** (`AlertEmail="dinhkhang787@gmail.com"`, `EnableApiAccessLog="false"`), gắn đủ `Project` & `Owner` cho **`26/45` tài nguyên** (phủ toàn bộ tài nguyên chính, kể cả **3 Alarms & `RateLimitedApiGateway-Dashboard`**; `19` tài nguyên còn lại là policy, permission, route/integration/resource/method, deployment, subscription và `2` SQS ESM).
* **Outputs thực tế (`6/6` Outputs):**
  * `DispatchEndpointUrl`: `https://jr7y57s3sf.execute-api.us-east-1.amazonaws.com/prod/v1/dispatch`
  * `MockApiEndpointUrl`: `https://xfn25w1nt6.execute-api.us-east-1.amazonaws.com/external/v1/notify`
  * `IngressApiKeyId`: `ba8o5r8ic8` *(Usage Plan `rlg-standard-usage-plan`, ID `8z19xr`, Rate `20 rps` / Burst `40`)*
  * `AlertsTopicArn`: `arn:aws:sns:us-east-1:381491897911:rlg-gateway-alerts`
  * `HighPriorityDlqUrl`: `https://sqs.us-east-1.amazonaws.com/381491897911/rlg-high-priority-dlq`
  * `LowPriorityDlqUrl`: `https://sqs.us-east-1.amazonaws.com/381491897911/rlg-low-priority-dlq`

### 4.2. Diễn biến 3 lượt hoạt động & Kết quả Integration Test v3 (`--full-aging --wait-dlq`)

Để đảm bảo số liệu nhất quán giữa các ảnh minh chứng, báo cáo ghi nhận rõ **3 khung thời gian thực tế trong ngày `23/12/2026`**:

1. **`15:56`–`16:01 UTC` (`22:56`–`23:01`):** Lần chạy Test v3 thứ nhất (`75 High`, `t2-idem-1798041390919`, `429 = 3`, DLQ `0 -> 1`) → sinh ra 2 email cảnh báo **`07c_sns_email_mock_429.png`**, **`07c_sns_email_high_dlq.png`** và log **`10a_consumer_ssm_dup_logs.png`**.
2. **`16:22`–`16:23 UTC` (`23:22`–`23:23`):** Bắn lại burst `429` thủ công (trong khi `rlg-high-dlq-messages-detected` vẫn đang `In alarm`) để chụp đồng thời cả 2 alarm `In alarm` trên **`07b_cloudwatch_alarms_in_alarm.png`** (khớp 2 sự kiện `CreateLogStream` của `rlg-mock-api` lúc `23:22:56–59` trên ảnh **`11`**).
3. **`16:40:59`–`16:44 UTC` (`23:40`–`23:44`):** Lần chạy Test v3 thứ hai (đã vá `test5_MlfqAging()` preload `HIGH` trước khi gửi `LOW`) → sinh ra ảnh **`06_integration_test_v3_pass.png`** và Dashboard **`08_cloudwatch_dashboard_v3.png`**.

| Kịch bản (`06_integration_test_v3_pass.png`) | Tải & Kiểm tra chính | Kết quả đo thực tế trên AWS | Kết luận |
| :--- | :--- | :--- | :---: |
| **Test 0 – Ingress Security** | Thiếu `x-api-key`, sai `x-api-key`, và body sai schema (`requestId` kiểu number) | API Gateway chặn trực tiếp **`403`** (thiếu/sai key) và **`400 - Invalid request body`** (`RequestValidator`) | **PASS** |
| **Test 1 – Mock API Auth & Hard Limit** | Sai `X-Mock-Api-Key`, sau đó warm-up và bắn `8` req (`4 đợt × 2`) vào `MockApiEndpointUrl` | Từ chối sai key (`401`); `8` req hoàn tất trong **`452ms`**, cùng 1 giây `epochs=[1798044072]`: **`200 OK=5`**, **`429=3`**, lỗi khác `[]` | **PASS** |
| **Test 2 – Producer & Idempotency** | Service lạ (`400`), gửi `Idempotency-Key` hợp lệ kèm **1 bản trùng** (`t2-idem-1798044072835`) | Chặn service lạ (`400`); cả 2 tin trùng nhận `202` tại Producer, lọc trùng tại Consumer (`DUPLICATE_SKIPPED` – kiểm chứng ở lượt 1 qua ảnh `10a` với `t2-idem-1798041390919`) | **PASS** |
| **Test 3 – Priority & Rate Limiting** | Đẩy trước `12` tin `LOW`, sau đó `8` tin `HIGH` | Hoàn tất **`20/20`**, `0%` lỗi `429`; độ trễ trung bình từ đầu Test 3: **`High=8114ms`** vs **`Low=10381ms`** (chênh **`2267ms`**) | **PASS** |
| **Test 5 – Priority Aging (`MLFQ`)** | Preload `10` tin `HIGH` + đợi `last_high_ts` cập nhật → gửi `1` `LOW` + bơm tiếp `105` tin `HIGH` (tổng **`115` `HIGH`**) | **`t5-aged-low-1798044091397`** `COMPLETED` sau **`15185ms`** (`>= 15000ms => AGED_LOW`), xong sớm hơn tin `HIGH` cuối (**`+21173ms`**) đúng **`5988ms`** | **PASS** |
| **Test 4 – Error Handling & DLQ** | Gửi `simulateStatus: 400` và `simulateStatus: 500` (`X-Priority: high`), bật `--wait-dlq` | Tin `400` bị loại bỏ ngay (`DROPPED_400`); sau `~90s`, **`rlg-high-priority-dlq`** tăng từ **`1 -> 2` message** | **PASS** |

### 4.3. Phân tích Giám sát (Dashboard v3, SNS Alarms, Logs, X-Ray & CloudTrail)

* **CloudWatch Dashboard (`08_cloudwatch_dashboard_v3.png`, `16:31`–`16:45 UTC`):**
  * *Mock API Attempted RPS & 429:* `16:41` có đỉnh `8` RPS và `429 = 3` (Test 1); `16:42` giảm còn `1` và `0`.
  * *End-to-End Latency by Class:* Hiện đủ **3 lớp ưu tiên** tại `16:41` — `HIGH` (xanh dương, `~2.8 sec`), `NORMAL_LOW` (xanh lá, `~8–9 sec`), và **`AGED_LOW` (chấm cam, sát dưới `15.6 sec` — khớp chính xác `15185ms`)**; sang `16:42` nhánh `HIGH` vượt `28.4 sec` do backoff retry của `t4-err500`.
  * *Gateway Success Rate (%):* **`98.57%`** tại `16:41` (`138 / (138 + 2)` lượt gọi Test 2/3/5 + `t4-err400` + lỗi đầu `t4-err500`); về `0%` ở `16:42` khi chỉ còn các lượt retry của `t4-err500`.
  * *SQS Queue Depth, DLQ & Oldest Age:* `rlg-high-priority-dlq` tăng **`1 -> 2`** lúc `16:44`; `ApproximateAgeOfOldestMessage` của `rlg-high-priority-queue` đạt đỉnh **`41 sec`** ngay trước khi redrive vào DLQ.
  * *API Gateway Ingress:* Trên Widget 5, trục X hiển thị lặp nhãn `16:41` hai lần (`16:40, 16:41, 16:41, 16:42, 16:43, 16:44, 16:45`): điểm dữ liệu đầu (`~11` req, `IntegrationLatency = 313.5 ms` cao hơn `Latency` tổng `~230–240 ms` do `3` request `403`/`400` bị chặn trực tiếp tại API Gateway không invoke Lambda) rơi vào nhãn `16:41` đầu vì Test 0 khởi chạy lúc `16:40:59.281Z`; điểm **`Count = 134`, `0` lỗi `4XX/5XX`, độ trễ ổn định `72 ms`** nằm tại nhãn **`16:41` thứ hai** (cách `16:45` đúng 4 khoảng phút, thuộc mốc `16:41`).
* **SNS Alarms & Email (`07a`, `07b`, `07c`):** Subscription `dinhkhang787@gmail.com` đã ở trạng thái **`Confirmed`** (xác minh qua Console `07a` và CLI `list-subscriptions-by-topic`). Cả 2 alarm `rlg-mock-429-detected` (`16:23:10 UTC`) và `rlg-high-dlq-messages-detected` (`16:01:55 UTC`) đều bật **`In alarm`** và gửi email thật về hộp thư (`Mock429Count = 3.0` lúc `15:57:10 UTC` và `rlg-high-priority-dlq = 1.0` lúc `16:01:55 UTC`). *(Ghi chú UI: banner `pending confirmation` và nhãn `Warning` trên ảnh `07b` nhiều khả năng do độ trễ đồng bộ hoặc trạng thái hiển thị cũ trên CloudWatch Console, không ảnh hưởng việc gửi email thực tế.)*
* **CloudWatch Logs (`10a`):** Truy vấn Log Analytics / Logs Insights trên `/aws/lambda/rlg-consumer-high` quét `252 records (77.8 KB)` xác nhận trực tiếp trên AWS **2 dòng `SSM_CACHE_LOADED`** (`ttlMs: 300000`, khớp `RC = 2`) và **1 dòng `DUPLICATE_SKIPPED`** (`requestId: "t2-idem-1798041390919"`). Cơ chế `TTL`, `in-flight deduplication` và `forceRefresh` được kiểm chứng tự động bằng Unit Test `#14`, còn biến chống ghi đè `cacheEpoch` được kiểm chứng qua rà soát mã nguồn `src/shared/ssm-cache.mjs`.
* **Giới hạn quyền & phiên CLI trên Learner Lab (`03a`/`03c`, `09a`/`09b`, `11`):**
  * *AWS X-Ray:* Cả 4 hàm Lambda đều xác nhận **`TracingConfig: Active`** và API Gateway REST stage `prod` bật **`tracingEnabled: True`** (`09b`), nhưng role phiên `voclabs` bị chặn quyền đọc `xray:GetTraceSummaries` / `xray:GetServiceGraph` (`AccessDeniedException`, Console `Trace Map` báo `Permission Error` ở `09a`).
  * *AWS CLI cũ:* `03a` và `06` hiển thị `MaxConc: None` / `MaxConcurrency=undefined` do bản **`aws-cli/2.1.11`** trên terminal Lab cũ không parse `ScalingConfig`; ảnh Lambda Console **`03c_lambda_console_triggers.png`** (bù thiếu sót ảnh `#07` Tuần 2) đã xác nhận rõ `Batch size: 5`, **`Maximum concurrency: 2`**, `Report batch item failures: Yes`.
  * *CloudTrail (`11`):* Ghi nhận `UpdateFunctionCode2...` (`22:21:24`), `ConsoleLogin` (`22:25:29`), các sự kiện `CreateLogStream` đúng quỹ `RC = 4/2/2/2`, và đợt `CreateLogStream` thứ hai của `rlg-mock-api` lúc `23:22:56–59` khớp với lượt bắn burst `429` thủ công ở mục 4.2.

---

## 5. DANH MỤC ẢNH MINH CHỨNG TUẦN 3 (`evidence/week3/`)

| STT | Tệp minh chứng | Nội dung xác minh (Account `381491897911`, `us-east-1`, `23–24/12/2026`) | Trạng thái |
| :---: | :--- | :--- | :---: |
| 1 | [01_deploy_v3_cli_outputs.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/01_deploy_v3_cli_outputs.png) | `16/16` Unit Test, `Template hop le`, gói `gateway-v3-db9f61d69abc.zip`, bảng `Outputs`, `$0 of $50` | Đã lưu |
| 2 | [02a_cfn_stack_resources.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/02a_cfn_stack_resources.png) | CloudFormation Console: `UPDATE_COMPLETE`, `Resources (45)` | Đã lưu |
| 3 | [02b_cfn_stack_tags.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/02b_cfn_stack_tags.png) | Stack Info & Tags (`Owner`, `Project`), `Updated time: 22:21:18 UTC+0700` | Đã lưu |
| 4 | [02c_alarms_dashboard_tags_cli.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/02c_alarms_dashboard_tags_cli.png) | CLI kiểm đếm `45` tài nguyên & tag trực tiếp trên 3 Alarms + `GatewayDashboard` | Đã lưu |
| 5 | [03a_lambda_rc_esm_cli.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/03a_lambda_rc_esm_cli.png) | CLI xác nhận `RC = 4/2/2/2`, `BatchSize=5`, `ReportBatchItemFailures` *(bù `#07` Tuần 2)* | Đã lưu |
| 6 | [03b_lambda_console_rc_triggers.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/03b_lambda_console_rc_triggers.png) | Lambda Console `rlg-consumer-high`: `Reserved concurrency: 2` *(bù `#07` Tuần 2)* | Đã lưu |
| 7 | [03c_lambda_console_triggers.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/03c_lambda_console_triggers.png) | Lambda Console Triggers: `Batch size: 5`, **`Maximum concurrency: 2`**, `Report batch item failures: Yes` | Đã lưu |
| 8 | [04a_sqs_sns_policies_cli.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/04a_sqs_sns_policies_cli.png) | `QueuePolicy` (`DenyInsecureTransport`) trên cả 4 SQS + `TopicPolicy` trên SNS | Đã lưu |
| 9 | [04b_s3_security_ssm_metadata_cli.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/04b_s3_security_ssm_metadata_cli.png) | S3 HTTPS-only, Versioning, `AES256`, Lifecycle `30d`, SSM `SecureString` metadata | Đã lưu |
| 10 | [05a_apigw_method_validator_console.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/05a_apigw_method_validator_console.png) | REST API `/v1/dispatch` `POST`: `API key required: True`, `rlg-dispatch-body-validator` | Đã lưu |
| 11 | [05b_apigw_usage_plan_console.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/05b_apigw_usage_plan_console.png) | Usage Plan `rlg-standard-usage-plan` (`8z19xr`): `Rate: 20 rps`, `Burst: 40` | Đã lưu |
| 12 | [06_integration_test_v3_pass.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/06_integration_test_v3_pass.png) | Integration Test v3 `--full-aging --wait-dlq`: Test 0–5 PASS (`AGED_LOW = 15185ms`, DLQ `1 -> 2`) | Đã lưu |
| 13 | [07a_sns_confirmed.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/07a_sns_confirmed.png) | SNS Topic `rlg-gateway-alerts`: `dinhkhang787@gmail.com` trạng thái **`Confirmed`** | Đã lưu |
| 14 | [07b_cloudwatch_alarms_in_alarm.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/07b_cloudwatch_alarms_in_alarm.png) | Cả 2 alarm `rlg-mock-429-detected` & `rlg-high-dlq-messages-detected` cùng **`In alarm`** | Đã lưu |
| 15 | [07c_sns_email_high_dlq.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/07c_sns_email_high_dlq.png) | Email cảnh báo thật `rlg-high-dlq-messages-detected` (`16:01:55 UTC`) | Đã lưu |
| 16 | [07c_sns_email_mock_429.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/07c_sns_email_mock_429.png) | Email cảnh báo thật `rlg-mock-429-detected` (`15:57:10 UTC`, `3.0` lỗi `429`) | Đã lưu |
| 17 | [08_cloudwatch_dashboard_v3.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/08_cloudwatch_dashboard_v3.png) | Dashboard v3 đủ 5 widget (có chấm cam **`AGED_LOW`**, `98.57%`, `IntegrationLatency`, `OldestAge`) | Đã lưu |
| 18 | [09a_xray_tracemap_permission_limit.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/09a_xray_tracemap_permission_limit.png) | `Trace Map` báo `Permission Error` (giới hạn quyền `voclabs` trên Learner Lab) | Đã lưu |
| 19 | [09b_xray_tracing_config_cli.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/09b_xray_tracing_config_cli.png) | X-Ray `AccessDeniedException` trên CLI; 4 Lambda `Active` & API GW `tracingEnabled: True` | Đã lưu |
| 20 | [10a_consumer_ssm_dup_logs.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/10a_consumer_ssm_dup_logs.png) | Logs Insights: 2 dòng `SSM_CACHE_LOADED` (`ttlMs: 300000`) & `DUPLICATE_SKIPPED` | Đã lưu |
| 21 | [11_cloudtrail_sts_event_history.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/11_cloudtrail_sts_event_history.png) | CloudTrail Event History (`UpdateFunctionCode2...`, `ConsoleLogin`, `CreateLogStream`) | Đã lưu |
| 22 | [12_cleanup_and_budget.png](https://github.com/zzDucKhang/serverless-rate-limit-gateway/blob/main/evidence/week3/12_cleanup_and_budget.png) | Kết quả xóa stack (`DELETE_COMPLETE` `07:00:03 UTC`, `Lambdas rlg-*` trống, `SQS rlg-*: None`, `$0.1 of $50`) | Đã lưu |

---

## 6. CÁC GIỚI HẠN ĐÃ BIẾT (KNOWN LIMITATIONS) & KẾ HOẠCH TUẦN 4

* **Giới hạn đã ghi nhận (v3):**
  1. Nếu xoay nóng `/rate-limit-gateway/mock-api-key` khi `rlg-mock-api` đang cache `5 phút`, có thể phát sinh lỗi `401` tạm thời tối đa `5 phút` (production nên dùng dual-key / grace period).
  2. Ba bảng DynamoDB và `RateLimitedApiGateway-Dashboard` dùng tên cứng chưa gắn `${EnvPrefix}` (chỉ chạy 1 stack/account/region).
  3. `EnableApiAccessLog` giữ mặc định `"false"` do giới hạn `LabRole` của AWS Learner Lab không cho phép tạo mới IAM Role để gắn `CloudWatchRoleArn` cấp tài khoản cho API Gateway REST Access Logging.
* **Tiền đề mở rộng (*Path to a Large-Scale Special Topic*):** Thiết kế v3 tái sử dụng trực tiếp cho các giai đoạn sau: **Phase 2** (đa consumer & quota đa dịch vụ dựa trên `service_id`, `ConsistentRead` + khóa lạc quan `version`, `cacheEpoch` và `EnvPrefix`), **Phase 3** (mở rộng Dashboard & cảnh báo SNS từ cấu hình `observability/`), và **Research** (đã tách mô-đun `src/shared/rate-limiters/token-bucket.mjs` để bổ sung/so sánh *Leaky Bucket* và *Sliding Window* trên AWS ở báo cáo nghiên cứu).
* **Kế hoạch Tuần 4 (Testing, Cost Optimization, Cleanup, Report & Demo):**
  1. Dọn dẹp toàn bộ S3 object versions cũ bằng `scripts/cleanup-s3-versions.sh` (kiểm tra sạch `Versions` và `DeleteMarkers`).
  2. Chạy tổng kiểm thử, thu thập ảnh **Cost Explorer theo Service/Tag** vào `evidence/cost-report/` và minh chứng dọn dẹp cuối kỳ vào `evidence/cleanup/`.
  3. Xuất cấu hình JSON Dashboard & mô tả Alarms vào thư mục `observability/` (hạng mục từng dự kiến ở kế hoạch Tuần 2 được dời sang Tuần 4 để đồng bộ cùng bản cấu hình cuối kỳ), đồng bộ 2 nhãn nhỏ trên bộ sơ đồ v3 (`Bad schema -> 400` ở bước `1b` và `Access Log (optional, off on Lab)`), cập nhật `demo/demo-script.md`, quay video demo `<= 10 phút` và tổng hợp báo cáo cuối kỳ (PDF/DOCX, `15–30 trang`).