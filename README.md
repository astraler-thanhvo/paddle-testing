# paddle-testing

Dashboard + API để test subscription Paddle (sandbox) và thu thập webhook `transaction.*`, `subscription.*`, `adjustment.*`, `payout.*`.

```bash
bun install
bun run dev        # http://localhost:3000
bun run typecheck
```

`.env`:

```
PADDLE_API_KEY=...            # sandbox API key cho dashboard nội bộ (bỏ trống: chỉ /tester chạy)
PADDLE_WEBHOOK_SECRET=...     # secret của notification destination trỏ về /api/v1/webhook
PADDLE_CLIENT_TOKEN=test_...  # client-side token cho Paddle.js checkout
# PADDLE_ENV=production       # mặc định sandbox
```

## Webhook

- Endpoint: `POST /api/v1/webhook`. Verify `Paddle-Signature` (HMAC-SHA256, lệch tối đa 5s); webhook sai chữ ký vẫn được lưu và đánh dấu.
- Lưu vào SQLite `data/paddle-testing.sqlite` và file JSON `webhooks/<test-case>/<time>-<seq>_<event>_<event_id>.json`.
- Đặt **Test case label** trên header trước mỗi kịch bản; webhook không có label được lưu là `_unlabeled`.
- Có thể cho endpoint trả 400/500 để test retry (sandbox retry 3 lần trong ~2 phút).

## "Tua nhanh" thời gian

| Cách | Dùng cho |
|---|---|
| **Fast-forward**: PATCH `next_billed_at` = now + N phút (**N ≥ 30**, giới hạn của Paddle) | Renewal thật, scheduled cancel/pause tới hạn thật |
| Hành động API thật (cancel/pause/resume/activate/change plan/charge/refund/revise/cancel txn) | Phần lớn event |
| Thẻ `4000 0027 6000 3184` + Fast-forward | Renewal fail **thật** → `past_due`, `payment_failed` |
| **Simulator** (Paddle Simulations API) | Các kết cục dunning, `subscription.imported`, `payout.*` — chỉ gửi webhook, không đổi dữ liệu thật. Destination phải có traffic source `simulation`/`all` |

Lưu ý của Paddle: không sửa được subscription khi renewal còn < 30 phút hoặc đang `past_due` (trừ xoá scheduled change); revise transaction chỉ 1 lần; sandbox tự approve refund mỗi ~10 phút.

Thẻ sandbox: `4242 4242 4242 4242` thành công · `4000 0000 0000 0002` bị từ chối · `4000 0027 6000 3184` lần đầu OK, các lần sau bị từ chối · `4000 0038 0000 0446` 3DS.

## Tester console (`/tester`)

Trang cho tester/dev của từng project tự thao tác trên **sandbox của họ**, như sandbox Apple/Google nhưng mỗi bước do tester bấm. Webhook đi tới notification destination của tài khoản họ (server host), không về collector này.

- Tester nhập API key sandbox (`pdl_sdbx_apikey_…`), lưu ở localStorage. Paddle API không cho gọi từ trình duyệt (CORS), nên mỗi request đi qua `POST /api/v1/tester/paddle` kèm header `X-Paddle-Api-Key`. Server chỉ chuyển tiếp: không lưu, không ghi API log, từ chối key live và các endpoint ngoài danh sách cho phép.
- Có sẵn body (tự tính, sửa được trước khi gửi) cho: fast-forward, cancel (cuối kỳ), remove scheduled change, refund full/partial, và chargeback giả lập (`adjustment.created` qua Simulator, dựng từ transaction tester nhập; destination phải nhận traffic `simulation`/`all`). Mở `/tester?dev` để có thêm cancel ngay (`immediately`), pause và resume.
- Liệt kê thẻ test ở trên.

## Test tự động (E2E)

Cần server đang chạy và Paddle đang gửi webhook về `/api/v1/webhook`. Lần đầu cài trình duyệt headless: `bunx playwright install chromium`.

```bash
bun scripts/e2e.ts                # toàn bộ (~35 phút, phần lớn là chờ renewal thật)
bun scripts/e2e.ts fails-later    # chỉ renewal fail thật (thẻ 3184, có 3DS giả lập)
bun scripts/e2e.ts invoice-sims   # invoice thủ công + simulations
bun scripts/e2e.ts chargebacks    # chargeback qua simulator (cần đã có ít nhất 1 refund thật)
bun scripts/e2e.ts plan-change    # đổi plan: upgrade, downgrade, upgrade bị từ chối thanh toán (~8 phút)
bun scripts/e2e.ts downgrade-credit  # downgrade rồi renew tới khi hết credit balance (~1–3 giờ)
bun scripts/e2e.ts paid-trial     # paid trial: checkout trả giá trial, rồi renew giá gốc (~35–55 phút)
bun scripts/e2e.ts non-subscription  # mua 1 lần (price không có billing_cycle), giá gồm thuế và chưa gồm thuế (~2 phút)
bun scripts/e2e.ts discount       # checkout có discount, renew tới kỳ đầu tiên không còn discount (~35 phút – 2 giờ)
```

- Checkout được thanh toán bằng Chromium headless trên trang `/checkout` (tự bấm Approve khi gặp 3DS giả lập).
- Mỗi kịch bản gắn label `auto-*`; entity (`txn_`/`sub_`/`adj_`) được ghim vào label qua `PUT /api/v1/entity-labels/:id`, nên webhook đến muộn (renewal sau 30 phút) vẫn vào đúng test case.
- Price mặc định là price của sandbox hiện tại; đổi bằng `E2E_PRICE_MONTHLY`, `E2E_PRICE_TRIAL`, `E2E_PRICE_ONE_TIME`, `E2E_PRICE_WEEKLY`.
- **Đổi plan** dùng `prorated_immediately` như host: weekly → monthly (`auto-plan-upgrade`), monthly → weekly (`auto-plan-downgrade`), weekly → monthly với thẻ 3184 (`auto-plan-upgrade-payment-failed`). Report in thứ tự webhook và `origin`/totals của transaction do việc đổi plan tạo ra.
- **Downgrade rồi tiêu hết credit** (`auto-plan-downgrade-credit`): monthly → weekly với `prorated_immediately`, phần thời gian chưa dùng của gói monthly thành credit balance của customer. Sau đó fast-forward từng kỳ renew (tối đa 6 kỳ, mỗi kỳ ≥ 30 phút) và in totals của transaction renewal (`credit`, `grand_total`) cùng credit còn lại, cho tới kỳ đầu tiên thẻ bị charge lại (`grand_total` > 0).
- **Paid trial** (`auto-paid-trial`): price có `trial_period.unit_price` (mặc định $0.99 cho 3 ngày, rồi $9.99/tháng; đổi bằng `E2E_PRICE_PAID_TRIAL`). In transaction checkout (`grand_total` = giá trial, `billing_period` = kỳ trial) và `trial_period`, rồi fast-forward tới hết trial và in transaction renewal đầu tiên.
- **Mua 1 lần** (`auto-non-subscription-tax-included` / `-tax-excluded`): checkout price one-time với `tax_mode=internal` (thuế nằm trong giá, `total` = giá niêm yết) và `tax_mode=external` (thuế cộng thêm, `subtotal` = giá niêm yết). Kiểm tra transaction `completed` có `subscription_id = null` và không có webhook `subscription.*`. Đổi price bằng `E2E_PRICE_ONE_TIME`, `E2E_PRICE_ONE_TIME_TAX_EXCLUDED`.
- **Discount** (`auto-discount`): đọc discount (`E2E_DISCOUNT_ID`, mặc định `dsc_01jzpf3a6b806ks3xm319sswb5`), checkout với `discount_id` (price đầu tiên trong `restrict_to` nếu discount bị giới hạn, không thì gói monthly). In `discount_id` và `totals.discount` của transaction checkout. Nếu discount `recur`, fast-forward tối đa 3 kỳ renew, dừng ở kỳ đầu tiên không còn discount (tương đương intro offer chuyển sang giá gốc).
- Simulator cần destination có traffic source `simulation`/`all`.
- **Chargeback** không tạo được thật (action read-only, sandbox không có thẻ dispute): script gửi `adjustment.created` qua simulator với payload dựng từ một refund thật. Status, `chargeback_fee` (20.00; thực tế dao động 15–20 tuỳ giao dịch), `retained_fee` (= `fee`) và dấu số tiền theo webhook production (2026-12-23): action `*_reverse` gửi số âm. Riêng 2 action `chargeback_warning*` chưa có mẫu thật, dùng cùng quy tắc.
- Báo cáo: `data/e2e-report-<run>.json`.

## Cấu trúc

```
src/
  server.ts            Bun.serve: dashboard + routes
  config.ts, errors.ts, db.ts
  shared/              type dùng chung cho API và dashboard
  store/               SQLite: webhooks, settings, log API call
  webhooks/            receiver (verify + lưu) và danh mục event
  paddle/              REST client + subscriptions / transactions / notifications
  routes/              http helpers, collector routes, paddle routes
  dashboard/           React UI (lib/ + tabs/) và trang checkout Paddle.js
```

## API chính (`/api/v1`)

- `GET /coverage`, `GET /test-cases`, `GET /webhooks?event_type=&test_case=&subscription_id=&transaction_id=&q=`, `GET /webhooks/:id`, `GET /export?test_case=`
- `GET|PUT /settings` (`testCase`, `webhookResponseStatus`)
- `/paddle/subscriptions/:id/{fast-forward,pause,resume,cancel,activate,remove-scheduled-change,items,charge,payment-method-transaction}`
- `/paddle/transactions`, `/paddle/transactions/:id/{cancel,revise}`, `/paddle/adjustments`
- `/paddle/simulations`, `/paddle/notification-settings`, `/paddle/raw` (gọi endpoint Paddle bất kỳ)
