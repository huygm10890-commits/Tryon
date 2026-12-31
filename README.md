# Thay Đồ Ảo — web thay quần áo giữ nguyên mặt, vóc dáng và khung cảnh

Web app Node.js **không dependency**, chạy trên điện thoại như app (PWA), **không giới hạn lượt**.

## Cơ chế giữ nguyên mặt / vóc dáng / cảnh

1. Bạn kéo khung chọn **vùng quần áo** trên ảnh.
2. Client crop đúng vùng đó rồi gửi cho model ảnh (kèm ảnh trang phục nếu có).
3. Kết quả AI được **ghép lại vào ảnh gốc qua mask viền mềm** (canvas).
4. Mọi pixel **ngoài khung** lấy 100% từ ảnh gốc → khuôn mặt, tóc, bàn tay, ánh sáng, hậu cảnh **không thể bị thay đổi**.

Vùng ghép càng nhỏ thì càng chắc chắn giữ nguyên; khung chỉ nên ôm quần áo.

## Chạy

```bash
cd tryon
node server.js              # http://localhost:8080
PORT=3000 node server.js    # đổi cổng
```

Yêu cầu Node 18+ (đã test trên Node 22).

## Bật chế độ thay đồ thật (API key)

Chưa có key → chạy **demo** (trả lại ảnh gốc, test được toàn bộ UI/ghép ảnh). Đặt một trong các biến sau:

| Provider | Biến môi trường | Ghi chú |
|---|---|---|
| Google Gemini 2.5 Flash Image ("nano banana") | `GEMINI_API_KEY` | Rẻ, nhanh, hiểu mô tả tiếng Việt tốt; key miễn phí ở AI Studio |
| OpenAI gpt-image-1 | `OPENAI_API_KEY` | Chất lượng cao, edit nhiều ảnh |
| Replicate `google/nano-banana` | `REPLICATE_API_TOKEN` | Dùng khi muốn đổi model replicate |

Chọn thủ công: `TRYON_PROVIDER=gemini node server.js`

Ví dụ:

```bash
GEMINI_API_KEY=abc123 node server.js
# hoặc
GEMINI_API_KEY=abc123 PORT=8080 node server.js
```

## Giới hạn lượt

**Mặc định 0 = không giới hạn.** Nếu muốn chặn (cho web công khai):
`TRYON_DAILY_LIMIT=50 node server.js` (50 lượt/ngày/IP).

Giới hạn thật sự nằm ở hạn mức của API key (Gemini/OpenAI free tier đều có quota).

## API

| Method | Path | Mô tả |
|---|---|---|
| GET | `/api/config` | provider, model, giới hạn |
| POST | `/api/generate` | `{prompt, person, garment?}` → `{image, url}` |
| GET | `/api/history` | lịch sử server (`out/`, `data/history.json`) |
| POST | `/api/history/clear` | xoá lịch sử |

Ảnh gửi dạng data URL base64. Body tối đa 30MB (`TRYON_MAX_BODY`).

## Nội dung

Endpoint từ chối prompt có ý định cởi đồ / nội y — web chỉ thay **quần áo mặc ngoài**.

## Deploy

Giống game OMG3Q: đẩy lên GitHub → Render Web Service
- Build: `npm install`
- Start: `node server.js`
- Env: thêm `GEMINI_API_KEY` (hoặc `OPENAI_API_KEY`)

⚠️ Render free: app ngủ sau ~15 phút, vào đợi ~1 phút. `out/` và `data/` mất khi restart.

## Dợt lỗi nhanh

- `demo` → ảnh trả về y nguyên là **đúng** (chưa có key).
- `Gemini 400 / không trả ảnh` → key sai, hết quota, hoặc model không hỗ trợ ảnh.
- Khung chọn quá lớn → AI có thể vẽ lại mặt → thu khung lại quanh quần áo.
