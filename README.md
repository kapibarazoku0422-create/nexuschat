# NexusChat — セットアップガイド

Discord風のリアルタイムチャットアプリです。

---

## 機能
- ✅ グループ & チャンネル管理（管理者のみ作成）
- ✅ リアルタイムメッセージ（WebSocket）
- ✅ リアクション（絵文字）
- ✅ 入力中表示（タイピングインジケータ）
- ✅ 既読/未読バッジ
- ✅ メッセージ削除（自分 or 管理者）
- ✅ メンバーリスト & オンライン状態
- ✅ 管理パネル（ユーザー・グループ管理）
- ✅ Markdownライク書式（**太字**、`コード`、```コードブロック```）
- ✅ 初回アクセス時の登録画面
- ✅ レスポンシブ対応

---

## Termux セットアップ

### 1. Termux に Node.js をインストール
```bash
pkg update && pkg upgrade
pkg install nodejs
```

### 2. このフォルダをスマホに転送
PCからスマホへ転送する場合：
```bash
# PC側（scp or adb push など）
adb push chat-app /data/data/com.termux/files/home/
```
または USB / クラウドで `chat-app` フォルダをコピー

### 3. 依存パッケージをインストール
```bash
cd chat-app
npm install
```

### 4. サーバー起動
```bash
node server.js
```

表示例：
```
✅  Chat server running → http://0.0.0.0:3000
   Admin: tkhr422 / tkhr0422
```

### 5. アクセス
- **スマホ本体から**: http://localhost:3000
- **同じWiFiの他の端末から**: http://[スマホのIPアドレス]:3000
  - スマホのIPを確認: `ip addr show wlan0`

---

## ポート変更（任意）
```bash
PORT=8080 node server.js
```

## バックグラウンドで起動（Termux）
```bash
nohup node server.js &
```
停止するには: `kill %1` または `pkill node`

---

## 管理者アカウント
| 項目 | 値 |
|------|-----|
| ユーザーID | `tkhr422` |
| パスワード | `tkhr0422` |
| 権限 | 管理者（グループ・チャンネル作成、ユーザー管理） |

---

## データ保存場所
- `data/users.json` — ユーザー情報
- `data/groups.json` — グループ情報  
- `data/channels.json` — チャンネル情報
- `data/messages.json` — メッセージ（最新200件/チャンネル）

---

## ファイル構成
```
chat-app/
├── server.js          # サーバー本体
├── package.json
├── data/              # 自動生成（初回起動時）
│   ├── users.json
│   ├── groups.json
│   ├── channels.json
│   └── messages.json
└── public/
    └── index.html     # フロントエンド（全部入り）
```
