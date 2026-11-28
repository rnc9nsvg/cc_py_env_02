# アーキテクチャ学習パズル

システムアーキテクチャを、部品を置いて動かしながら学ぶパズル。スマホ（縦画面）でも PC でも、タップだけで遊べる。

- 要件：[docs/requirements.md](docs/requirements.md)
- 全体図・このリポジトリで守ること：[docs/project.md](docs/project.md)
- 作業ルール：[CLAUDE.md](CLAUDE.md)

## 動かし方

```bash
npm ci
npm run dev     # 開発サーバー
npm test        # テスト（シミュレーション・全ステージの解法チェック）
npm run build   # 公開用ビルド（dist/）
```

## ステージを足すには

1. `src/stages/<id>.json` を作る（書き方は既存のファイルと `docs/requirements.md` の「10. ステージの定義方法」）
2. `tests/stage-cases/<id>.json` に「解法の例」と「ダメな例」を書く（ないとテストが落ちる）
3. `npm test` が通ればOK。数値バランスは実際に遊んで確かめる
