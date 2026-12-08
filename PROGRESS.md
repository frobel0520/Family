# 專案進度紀錄

更新：2026-10-29（Asia/Taipei）。本輪貼文文字編輯#7已合併、前端Pages已發布；Worker發布因本repo既有Actions bindings缺少而受阻，功能先以能力探測隱藏。沒有寄送推播或改寫正式產品資料。產品與既有發布紀錄見README及下方固定版本歷史，不以本次文件更新宣稱正式驗收完成。

## 2026-11-25 手機首頁

安裝提示預設收合，保留 Android 與 iOS 教學及「稍後再說」。本機 Chromium 的 375 px Android fixture 量得收合高度約 56 px，並確認展開、合成安裝事件與重新整理後維持略過。

## 下一步

- [x] 【高】SEC-P1-20261031（[ADR-001](docs/adr-001-worker-same-origin-frontend.md)）：Worker 已部署，舊 Pages 轉址已退役；Owner 回報 #15 手機流程實測完成。[公開首頁與靜態資產小樣本量測](docs/evidence/perf-same-origin-20261123.md)；[正式首頁與登入前後 API 已量測](docs/evidence/2026-11-24-production-latency.md)，登入 `/api/me` p50／p95 為 80／102 ms。

## 選做（手機驗證，Owner 2026-11-26 決定；資安相關除外）

- 選做：【低】佈告欄文字編輯 Owner 實際編輯驗證：run 40818546178 後來重跑成功，之後 publish-worker 皆成功；2026-11-25 正式 `/api/board/edit` 未登入回 401／403（不存在路由回 404），程式已上線。剩 Owner 登入後實際編輯一篇自己的貼文。2026-11-27 Owner 決定改為選做，不列待辦；任務板對應任務已取消。
- 選做：【中】手機PWA實測：確認安裝、從主畫面開啟及通知權限流程；既有本機／瀏覽器結果不代替家人真機回報。
- 選做：【中】行事曆首次真實提醒送達仍待自然使用證據；10/29唯讀account audit已確認原每5分鐘Cron已註冊，註冊及calendar-cron測試不等於送達，不為驗收發推播。

## 已取消

- 食譜辨識不確定品項校對：2026-11-25 Owner 決定不做，任務已取消；[逐項來源核對](docs/recipe-name-review.md) 保留，未改食譜。

## 延後評估

重複性行事曆活動依既有v1決定先不做；「今天吃什麼」隨機轉盤與每週菜單規劃表尚未排程，均不列為目前實作待辦。

## 歷史紀錄

[本輪整理前的完整進度](https://github.com/frobel0520/Family/blob/f3163bcec244965a9d416f6d06fbb4924eca3097/PROGRESS.md)保留於既有Git歷史。當時驗收、發布與限制以原紀錄為準；不在現行待辦重複帳號／服務設定資料，不改寫歷史。

