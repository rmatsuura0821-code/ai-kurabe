# 自動テストの使い方

このリポジトリには、GitHub Actions で動く安全性テストが3種類あります。実際のAPIは使わず、模擬の応答だけで確かめます（料金はかかりません）。

## 3つのテスト
| テスト | 設定ファイル | 結果の記録 | 確かめること |
|---|---|---|---|
| ブラウザ安全性 | `.github/workflows/browser-safety-smoke.yml` | `dev/browser-safety-results.json` | Chromium と WebKit、幅1280と390で、比べる・追質問・評価・分析・履歴・アプリ作成を通しで確かめる（40項目） |
| データ保存の安全性 | `.github/workflows/data-safety-smoke.yml` | `dev/data-safety-results.json` | 履歴の同時保存、保存失敗時の保護、バックアップの書き出しと復元（16項目） |
| ストリーム復旧 | `.github/workflows/stream-recovery-regression.yml` | `dev/stream-recovery-results.json` | 通信が途中で切れたときの再試行と失敗の判定（9項目） |

## 動かし方
- `app.js` や `backend.js` などを直接 push すると、該当するテストが自動で動きます。
- 手動で動かすときは、GitHub の「Actions」タブで、動かしたいテストを選び、「Run workflow」を押します。
- 動き終わると、結果の記録ファイルが自動で更新されます。`passed` と `failed` の数、`source_commit`（どの版を調べたか）を見てください。`failed` が0なら成功です。
- 自動処理（github-actions）が行った変更では、ほかのテストは自動で起動しません。必要なら手動で動かしてください。

## 確かめられないこと
- 実際のAPI（有料）での動作は、確かめていません。
- WebKit は Linux 版で、iPhone の Safari ではありません。iPhone での動作は、実機で確かめてください。
- 外部スクリプト（Markdown 表示用）は止めて、内蔵の代わりの表示処理を確かめています。

## 機能を足したときの決まり
- `app.js` を変えたら、`index.html` の `app.js?v=...` の版番号を変えます。変えないと、iPhone で古い画面が残ることがあります。
- 変更後にテストが成功したことを、結果の記録ファイルで確かめてから、完了とします。

## バックアップ
履歴と設定は、ブラウザの中（IndexedDB）に保存されています。バックアップの書き出しと復元は、データ保存のテストで確かめています。ブラウザのデータを消す前や、端末を替える前には、書き出しておいてください。
