# テスト用スクリーン一覧（2026-12-07 作成）

全てオリジナルのモック画面（コードで描画）。実在サイトのスクリーンショットではない。
理由：この VM のローカルブラウザからは外部サイトへ到達できない（プロキシのトンネル失敗を 2026-12-07 に2方式で確認：Playwright 素の起動／プロキシ明示指定の両方で ERR_TUNNEL_CONNECTION_FAILED。curl は到達可だが描画できない）。クラウドブラウザはスクリーンショットファイルをワークスペースへ渡せない。よって実在ページのスクショ取得は断念し、方法論（調整に使わない画面での予測 vs 実測クリックの比較）はそのまま維持できるモック画面で代替した。提出物・提出文では「8 screens: 4 built-in presets + 4 additional screens created for the study」と正確に表記すること（実在サイトのスクショとは書かない）。

生成スクリプト：`blinklab/scripts/draw-test-screens.mjs`（@napi-rs/canvas）。

| ID | ファイル | サイズ | 種別 | 内容 |
|---|---|---|---|---|
| tune-01 | tune-01-course.png | 1280×800 | 調整用 | オンライン講座 LP（SkillForge）。見出し左、価格カード右に CTA「Get Pro」、青い「Browse courses」 |
| holdout-01 | holdout-01-shop.png | 1280×800 | ホールドアウト | EC 商品ページ（Aura X5 ヘッドホン）。価格・評価・黄色い Add to Cart / Buy Now、右に Deal ボックス |
| holdout-02 | holdout-02-delivery-mobile.png | 390×780 | ホールドアウト | フードデリバリーアプリ（DeliverNow）。50% OFF バナー、店舗カード3件、下部ナビ |
| holdout-03 | holdout-03-news.png | 1280×800 | ホールドアウト | ニュース記事ページ（The Daily Circuit）。見出し・ヒーロー画像・右に購読ボックス |

調整用 5枚の残り4枚は BlinkLab の内蔵プリセット（SaaS LP / ハッカソン紹介ページ / モバイル登録画面 / ピッチスライド）。
ホールドアウト 3枚は v1 の調整には使わず、v2 の評価専用に封印する（v2 完成まで予測値の確認・重み調整に使わない）。
