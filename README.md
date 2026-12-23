# 60秒AI研究室（@ai60labtw）免費 AI 指令庫

本專案為 YouTube 頻道 **《60秒AI研究室》（`@ai60labtw`）** 的純靜態免費 AI Prompt 工具箱網站，支援直接於 GitHub Pages（HTTPS）或本機瀏覽器開啟，免登入即可一鍵複製各集完整指令，並隨排程時間自動切換影片連結狀態。

## 目錄結構

- `scripts/episodes_meta.json`：集數登記表（EP.01–EP.15 影片 ID、排程時間、分類、摘要與工具清單）。
- `scripts/sync_prompts.py`：資料同步與驗證腳本；以 `tools/yt-comment-bot/rules.json` 為唯一提示詞來源（Single Source of Truth）。
- `data/prompts.json`：由同步腳本自動產出的主資料檔。
- `data/tools.json`：由同步腳本自動產出的免費 AI 工具清單與聯盟分潤透明揭露。
- `data/prompts-data.js`：自動產出的 `window.AI60_PROMPTS` / `window.AI60_TOOLS` 備援檔，確保 `file://` 本機開啟與離線預覽不報 CORS 錯誤。
- `index.html` / `styles.css` / `app.js` / `favicon.svg`：瑞士編輯式靜態前端介面。

> **注意**：`data/` 底下三個檔案皆由 `sync_prompts.py` 自動生成，請勿手動直接編輯，以免下次同步被覆寫。

---

## 如何新增 EP.16 以上新集數

1. **先在自動回覆規則新增提示詞**
   於 `tools/yt-comment-bot/rules.json` 的 `channels.zh.rules` 新增該集規則（例如 `EP16_...`），維持第一則回覆以獨立行 `「...」` 包住完整純文字指令。
2. **登記集數中繼資料**
   開啟 `scripts/episodes_meta.json`，在 `episodes` 陣列尾端新增一筆物件，填入：
   - `ep`（如 `"EP.16"`）、`ep_num`（`16`）、`rule_name`（對應 `rules.json` 的 `name`）
   - `video_id`（YouTube Shorts 11 碼影片 ID）與 `publish_at`（ISO-8601 含 `+08:00` 時區）
   - `category`（`career` / `productivity` / `tools` 擇一）與 `secondary_categories`（可為 `[]`）
   - `title`、`summary`、`keywords`（1–2 個短關鍵字）、`tools_used`、`prompt_title`、`usage_tip`
   - 若新集數用到尚未收錄的免費工具，一併更新 `tools_catalog.tools`（保持官方 HTTPS 網址，無分潤時設 `affiliate_url: null`、`is_affiliate: false`）。
3. **執行同步與自動化驗證**（Windows PowerShell）：
   ```powershell
   cd C:\Users\user\.gemini\antigravity\scratch\yt-shorts-channel-kit\web\prompt-hub
   python scripts\sync_prompts.py
   python scripts\sync_prompts.py --check
   ```
   確認輸出 `[OK] Validation passed`（檢查集數完整性、純淨無寒暄開場、無外部網址、合法 JSON 與 JS 語法）。

---

## 重新部署至 GitHub Pages

驗證通過後，於 `web/prompt-hub` 目錄提交並推送至 `main` 分支即可自動觸發 GitHub Pages 更新：

```powershell
cd C:\Users\user\.gemini\antigravity\scratch\yt-shorts-channel-kit\web\prompt-hub
git status
git add scripts/episodes_meta.json data/prompts.json data/tools.json data/prompts-data.js
git commit -m "feat: add EP.16 prompt data"
git push origin main
```

等待約 30–60 秒後，重新整理 GitHub Pages 網址即可看到最新集數上線。
