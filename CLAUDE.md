# CLAUDE.md — AIモデル くらべ（Web版）

同じ質問を6社のAI（OpenAI / Claude / Gemini / Grok / DeepSeek / Mistral）に送り、回答を見比べるアプリ。
**ブラウザだけで動く静的サイト**で、GitHub Pages（このリポジトリの `main` 直下）から配信している。サーバーもビルド手順もない。

## 利用者について
- 利用者は日本語話者で、プログラマーではない。返事・画面の文言・コメントは **日本語・やさしい言葉・絵文字なし**。
- Mac と iPhone の両方で使う。iPhone の Safari（ホーム画面に追加したアプリ）でも必ず動くこと。

## ファイル
| ファイル | 役割 |
|---|---|
| `index.html` | 画面の部品。`<script>` は `backend.js` → `app.js` の順に読む |
| `app.js` | 画面の動き（比べる・評価・分析・まとめ・履歴・傾向・設定・同期の設定欄・ヘルプ） |
| `backend.js` | 「ブラウザの中のサーバー」。各社APIの呼び出し、保存（IndexedDB）、バッチ、GitHub同期 |
| `style.css` | 見た目（ライト/ダーク両対応、スマホ幅は `max-width:560px`） |
| `manifest.json`, `icon-*.png` | ホーム画面に追加したときのアプリ情報 |
| `dev/` | 開発用の模擬サーバーとテスト（下記）。アプリ本体からは読まない |

## 仕組み（大事）
- `app.js` は昔のサーバー版と同じく `fetch('/api/...')` を呼ぶ。`backend.js` が `window.fetch` を差し替え、
  `/api/` で始まる呼び出しだけをブラウザ内で処理する（`handle()` に全ルートがある）。それ以外は本物の fetch。
- 主なルート: `GET /api/settings`, `POST /api/keys`, `POST /api/selected|options|judgecfg`, `POST /api/models/refresh`,
  `POST /api/ask`（**NDJSON のストリーム**: 1行1イベント `{t}` 本文 / `{th}` 思考 / `{note}` / `{error}` / `{usage}` / `{sources}` / `{searches}` / `{replace}` / `{done}`）,
  `/api/runs...`（履歴）, `/api/batch...`, `/api/stats`, `/api/recommend`, `/api/genre`。
- 各社への送信は `backend.js` の `streamOpenAI`（OpenAI・xAI・DeepSeek 共通）/ `streamAnthropic` / `streamGemini` / `streamGeminiDeep` / `streamMistral`。
  振り分けは `STREAMERS`。モデルが対応しない設定はエラー文から判定して外し、注記を出して再送する（`stripUnsupported`）。
- Claude をブラウザから呼ぶため `anthropic-dangerous-direct-browser-access: true` ヘッダーが必要（消さない）。
- 接続先は `BASE`。`localStorage.kurabe_bases` で上書きでき、テストでは模擬サーバーに向ける。
- 保存: IndexedDB `ai-kurabe`（ストア `kv` / `runs` / `batches`）。APIキーは `kv.keys`。履歴とバッチは `_t`（最終更新ミリ秒）付き、削除は `{id, deleted:true}` の墓標。
- 画面への通知イベント: `kurabe-models`（モデル一覧が更新された）, `kurabe-sync`（同期の状態・変更内容）。画面からの操作は `window.Kurabe`。

## 端末間の同期（壊さないこと）
- 利用者の **非公開** リポジトリ（例 `ユーザー名/ai-kurabe-data`）に Git Data API で保存。Fine-grained token（Contents: Read and write）。
- ファイル形式: `runs/<id>.json`, `batches/<id>.json`, `settings.json`（`{selected|options|judge: {v, t}}`）, `keys.json`（合言葉で AES-GCM 暗号化、PBKDF2）。
- 競合は「`_t` / `t` が新しい方が勝つ」。**この形式を変えると、MacとiPhoneで古い版と新しい版が混ざったときにデータが壊れる**。変える必要があるときは、古い形式も読めるようにする。
- 公開リポジトリへの同期は拒否する（`private` を確認）。この安全策は外さない。

## 守ること
- **APIキー・トークンをコードやコミットに入れない。** このリポジトリは公開されている。
- 画面に新しい部品を足すときは `data-testid` を付ける。ネイティブの `confirm()` は使わず `askConfirm()`（画面内の確認）を使う。
- スマホ幅（390px）で崩れないこと。表は `.tw` で包んで横スクロールにする。
- 単価表は `app.js` の `PRICES`（USD/100万トークン）。ジャンル一覧 `GENRES` は `app.js` と `backend.js` の両方にあるので、変えるときは両方そろえる。
- 外部ライブラリは `index.html` の marked と DOMPurify だけ。ビルドツールは入れない（静的ファイルのまま Pages で配信するため）。
- 変更したら `index.html` の `?v=w3` のような版番号（3か所）を上げる。上げないと iPhone で古い画面が残ることがある。ヘルプのAIに渡す版名（`app.js` の `画面の版`）も同じ値にそろえる。

## 確かめ方（料金をかけずに）
実際のAPIを呼ぶと料金がかかるので、まず `dev/` の模擬サーバーで確かめる。
```
pip install fastapi uvicorn playwright && playwright install chromium
cd dev && uvicorn mock_providers:app --port 9100 &   # 6社の模擬
cd dev && uvicorn mock_github:app --port 9200 &      # GitHubの模擬（トークンは github_pat_TEST）
python3 -m http.server 9300 &                        # リポジトリ直下で
python3 dev/smoke_test.py && python3 dev/smoke_test.py 390
```
- `smoke_test.py` はキー保存→比べる→評価→傾向→ヘルプ→2台の同期・削除・合言葉違い、までを通しで確かめる。すべて OK になること。
- 模擬GitHubは起動中ずっとデータを持つので、テストを繰り返すときは再起動する。
- 手で確かめるときは `http://localhost:9300` を開き、開発者ツールで
  `localStorage.kurabe_bases = JSON.stringify({openai:'http://localhost:9100', anthropic:'http://localhost:9100', gemini:'http://localhost:9100', xai:'http://localhost:9100/xai', deepseek:'http://localhost:9100/ds', mistral:'http://localhost:9100/mi', github:'http://localhost:9200'})` を入れて再読み込みする。
  元に戻すときは `localStorage.removeItem('kurabe_bases')`。
- 新しい機能で模擬サーバーが対応していない呼び出しがあれば、`dev/mock_providers.py` に足す。

## 公開
`main` に push すると、1分ほどで GitHub Pages に反映される（https://rmatsuura0821-code.github.io/ai-kurabe/）。
push する前に、上のテストが通ること・スマホ幅で崩れないことを確かめる。
