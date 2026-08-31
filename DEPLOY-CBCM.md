# CBCM で自前配信する手順（自己ホスティング）

この拡張機能を Chrome ウェブストアを使わず、**この公開リポジトリから直接** CBCM（Chrome Browser Cloud Management / Google 管理コンソール）で強制インストール配信するための手順です。

## 固定情報

| 項目 | 値 |
| --- | --- |
| 拡張機能 ID | `aapemdfkfembphcbhgffmjmhcohhpafn` |
| updates.xml URL | `https://raw.githubusercontent.com/kiwiman0706-beep/TabGrouper/claude/chrome-auto-tab-grouping-004kmj/dist/updates.xml` |
| CRX URL | `https://raw.githubusercontent.com/kiwiman0706-beep/TabGrouper/claude/chrome-auto-tab-grouping-004kmj/dist/site-tab-grouper.crx` |

拡張機能 ID は `manifest.json` の `key`（公開鍵）から決まるため、鍵を変えない限り固定です。

## 管理コンソールでの設定

**方法1: 強制インストールリスト（推奨）**

管理コンソール →「デバイス › Chrome › アプリと拡張機能 › ユーザーとブラウザ」で、拡張機能を手動追加し、次の値を指定します。

- 拡張機能 ID: `aapemdfkfembphcbhgffmjmhcohhpafn`
- インストール元 URL（Update URL）: `https://raw.githubusercontent.com/kiwiman0706-beep/TabGrouper/claude/chrome-auto-tab-grouping-004kmj/dist/updates.xml`
- インストールポリシー: 「強制インストール」

**方法2: ポリシー（`ExtensionInstallForcelist`）**

```
aapemdfkfembphcbhgffmjmhcohhpafn;https://raw.githubusercontent.com/kiwiman0706-beep/TabGrouper/claude/chrome-auto-tab-grouping-004kmj/dist/updates.xml
```

> CBCM 管理下のブラウザでは、強制インストール指定した拡張はウェブストア外（自己ホスト）でもインストールが許可されます。

## バージョンを更新して再配信するとき

1. `manifest.json` の `"version"` を上げる（例: `1.0.0` → `1.0.1`）
2. 同じ鍵で再パッケージ（下記スクリプト）
3. `dist/site-tab-grouper.crx` と `dist/updates.xml`（`version=` を新しい番号に）を更新
4. コミット & プッシュ

管理下のブラウザは updates.xml を定期的に参照し、`version` が上がっていれば自動更新します。

## 再パッケージ手順（署名鍵 `key.pem` が必要）

`key.pem` は **この拡張の署名identity**です。リポジトリには含めていません（`.gitignore` 済み）。安全な場所に保管してください。

```bash
# 拡張ファイルだけの build/ を用意
rm -rf build && mkdir build
cp -r manifest.json background.js popup.html popup.css popup.js icons build/

# 同じ鍵で CRX を作る
chrome --pack-extension="$PWD/build" --pack-extension-key="$PWD/key.pem"
mv build.crx dist/site-tab-grouper.crx

# dist/updates.xml の version= を manifest と合わせる
```

## 鍵の取り扱い（重要）

- `key.pem` を**紛失**すると、同じ ID で更新版を署名できなくなります（別 ID の新拡張として配り直しになる）。
- `key.pem` が**流出**すると、第三者が同じ ID で偽の更新を署名できてしまいます。
- したがって `key.pem` は**公開リポジトリに置かず**、社内の安全な保管場所（シークレットマネージャ等）で管理してください。

## 補足: 配信ブランチ / 安定URLについて

上記 URL は現在の開発ブランチ（`claude/chrome-auto-tab-grouping-004kmj`）を指しています。運用では、配信専用に安定したブランチ（例: `main` や `release`）へマージし、その raw URL を使うのが安全です。ブランチ名を変えた場合は `manifest.json` の `update_url` と `dist/updates.xml` の `codebase` も合わせて更新してください。
