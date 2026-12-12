# 上流（Claudian）追従方針

Kirodian は [Claudian](https://github.com/YishenTu/claudian) の fork である。この文書は、
Claudian の進化を取り込みつつ、Kirodian 独自の実装（Kiro CLI 対応、Kiro 以外のプロバイダの削除）を
壊さずに追従を繰り返すための**恒久的なプロセス**を定める。upstream 追従の方針の
Single Source of Truth はこの文書とする。

- 一般の開発方針（位置付け、Provider 追加の原則、バージョニング、`push` 前レビュー）は
  [`.kiro/steering/kirodian-fork-policy.md`](../../.kiro/steering/kirodian-fork-policy.md) が定める。
  steering の §4 は、追従についてこの文書を指す。
- 追従作業の手順（コマンド、機械処理のルール）は
  [`.kiro/skills/sync-upstream/SKILL.md`](../../.kiro/skills/sync-upstream/SKILL.md) と子スキルが定める。
- 追従ごとの設計差分と判断の記録は [`upstream-compatibility.md`](./upstream-compatibility.md) に残す。

この 3 つの役割分担は次のとおり。

| 文書 | 答える問い | 更新の頻度 |
|---|---|---|
| この文書 | なぜ・何を基準に追従するか | 方針を変えるときだけ |
| `sync-upstream` スキル | どう手を動かすか | 手順が変わったとき |
| `upstream-compatibility.md` | 今回は何を取り込み、何を取り込まなかったか | 追従のたび |

## 1. 基本方針: 変更を「機能」ではなく「変更単位」で採用する

2 つの落とし穴を同時に避ける。

- commit 単位の cherry-pick だけだと、機能が依存する設計変更を見落とす。
- upstream を丸ごとマージすると、Kirodian が意図的に削除したプロバイダや機能が復活する。

upstream の変更を次の 4 つに分類し、採用方針を分ける。採用の単位はコミット数ではなく、
機能・設計変更の依存関係で決める。

| 分類 | 例 | 採用方針 |
|---|---|---|
| A. 独立した機能 | UI 改善、キーボード操作、チャット UX | 積極的に採用する |
| B. 共通基盤の改善 | 実行ライフサイクル、状態管理、共通 UI | 依存する変更も含めて採用する |
| C. Kirodian 固有部分への影響 | CLI 起動、認証、設定、モデル選択 | Kiro への影響を検証して採用する |
| D. 製品方針に合わない変更 | 対象外プロバイダの追加、不要な依存機能 | 原則採用しない。ただし共通基盤への影響は評価する |

特に B が重要。upstream が実行イベントの管理方法を変えたうえで新しい UI 機能を足した場合、
UI だけを移植しても動かない。機能追加のコミットだけを取らず、依存するリファクタリングまで
**ひとまとまり**で採用する。

D でも、共通基盤（中立層、共有 ACP 層）への変更が混ざることがある。D だからといって
機械的に全部を捨てず、中立層の差分は B として扱う。

steering §4 の「変更の意図を追う」と矛盾しない。Provider でない部分は追従し、Provider 固有の
変更はソースを取り込まず、設計思想だけを Kiro 側へ反映する。

## 2. ブランチ運用

Kirodian は GitHub Flow（`main` と短命ブランチ。`develop` は無い。`.kiro/steering/release-and-labels.md`）。
追従も同じ流れで行い、役割を 3 つに分ける。

| ブランチ | 役割 |
|---|---|
| `main` | リリース可能なコードのみ。直接 push しない。追従も機能開発も PR 経由で入れる |
| `chore/sync-upstream-<X.Y.Z>` | 追従専用の短命ブランチ。競合解消、対象外機能の除外、テスト追従をここで完結させる。`<X.Y.Z>` は取り込む upstream のタグ（`v` なし）。 |
| `feature/<番号>-<slug>` / `fix/<番号>-<slug>` | 個別の作業。独自機能の開発、バグ修正、upstream から独立して採用できる変更 |

追従ブランチは必ず最新の `origin/main` から切る。実績は `chore/sync-upstream-2.3.38`（PR #106）などを参照。

```mermaid
flowchart TD
    A["upstream/main と tag"] --> B["対象バージョン・変更一覧を確定"]
    B --> C["chore/sync-upstream-X.Y.Z を origin/main から切る"]
    C --> D["設計変更・依存関係を分析"]
    D --> E["共通基盤と必要な機能を統合"]
    E --> F["Kirodian 固有実装を修正"]
    F --> G["対象外機能の除外を確認"]
    G --> H["テスト・ビルド・動作確認"]
    H --> I{"§6 の受け入れ基準を満たす？"}
    I -->|No| F
    I -->|Yes| J["main へ PR"]
    J --> K["Kirodian としてリリース"]
```

### 追従専用ブランチを使う理由

- 個々の機能 PR に追従作業を混ぜると、機能の差分と追従の差分が混ざる。競合解消の妥当性を
  判断しにくくなる。
- 途中で追従を諦めたとき、作業ブランチまで巻き込まれ、どこまで取り込んだかを説明できなくなる。
- 追従専用ブランチなら、**上流追従そのものを独立した成果物としてレビュー**できる。

## 3. Git の取り込み方: 通常はマージ、例外的に cherry-pick

| 状況 | 方法 |
|---|---|
| バグ修正など単独で成立する変更 | cherry-pick、または同等の修正を移植する |
| 共通基盤と複数機能が連動する変更 | 依存関係を確認し、関連する変更をまとめて採用する |
| 大規模なアーキテクチャ変更 | 追従ブランチで upstream との差分を体系的に統合する |
| Kirodian に不要なプロバイダ固有機能 | 採用対象から除外する。ただし共通基盤との依存関係を確認する |

大規模な追従では、**Claudian の履歴を Git 上で追跡できること**を優先する。upstream のタグを
追従ブランチにマージする（`git merge <upstream-tag>`）。乖離が大きいときは、タグ単位で段階に割って
順に取り込む（upstream は squash 履歴のため、PR 単位では割れない。判断は
`assess-upstream-merge-cost` スキル）。単独のバグ修正に大きなマージは要らない。

**マージしただけで完成としない。** 削除済みプロバイダのコードが戻っていないか、Kirodian 独自の
挙動が変わっていないかを必ず確認する（§6）。

## 4. 追従の頻度と、週次チェック cron との役割分担

### 頻度

| タイミング | 作業 | 担当 |
|---|---|---|
| 週 1 回 | upstream の新バージョンを検出し、追従 Issue を起票する | 週次チェック cron（自動） |
| 月 1 回を基本 | 統合対象のバージョンを決め、追従 PR を作る | 人（または人が起動した開発ワーカー） |
| 臨時 | セキュリティ修正、重大なバグ、重要な互換性変更を優先して取り込む | 人 |
| リリース前 | upstream との乖離、未採用の重要な変更、既知の制約を棚卸しする | 人 |

頻度は運用しながら調整する。重要な設計変更が後続機能の前提になっているときは、
定期の統合を待たずに早めに取り込む。

### cron と本方針の役割分担

| | 週次チェック cron | 本方針（人・スキル） |
|---|---|---|
| 仕事 | 検出と起票だけ | 分類、統合、検証、記録 |
| 判断 | しない（決定論的スクリプト。LLM を使わない） | する（§1 の分類、§3 の取り込み方） |
| 入力 | upstream の最新タグ | 追従 Issue、upstream の変更 |
| 出力 | 追従 Issue（`chore(upstream): 最新 Claudian (upstream <tag>) に追従する`） | 追従 PR、`upstream-compatibility.md` の更新 |

cron の動き（スクリプト `kirodian_upstream_check.py`。KiroCrew の cron 用でリポジトリ外にある）。

1. `git fetch upstream --tags` で最新の semver タグを調べる。
2. 前回通知したタグと同じなら何もしない。
3. 同種の open な追従 Issue があれば、起票しない。
4. なければ、追従 Issue を `enhancement` ラベルで起票する。

重複起票は、state ファイルの最終通知タグと、`gh issue list` のタイトル一致の二段で防ぐ。

**cron の Issue 本文は目安であり、手順の正ではない。** 追従の手順は `sync-upstream` スキルに従う。
cron が書く手順の概要は、スキルより単純化されている（§7 の差分を参照）。

## 5. Kirodian 独自変更を守る仕組み

### A. 変更の所有者を明確にする

ファイル単位で厳密には分けられないため、まずディレクトリと機能の単位で分類する。
境界が曖昧な部分を重点的に記録する（`upstream-compatibility.md`）。

| 区分 | 意味 | 例 |
|---|---|---|
| Upstream-owned | 原則 Claudian の実装に追従する | `src/core/`、`src/features/`、`src/style/`、共有 ACP 層 `src/providers/acp/` |
| Kirodian-owned | Kirodian 独自の実装 | `src/providers/kiro/`、`.kiro/`、`docs/architecture/`、`docs/adr/` |
| Shared with adaptations | 共通基盤だが Kirodian 向けの調整がある | `src/providers/index.ts`、`src/providers/defaultProviderConfigs.ts`、i18n のブランド表記、`.github/workflows/ci.yml`、`scripts/ciTestSelection.mjs`、`README.md` |

Kirodian-owned は steering §5（Kiro 固有ロジックを `src/providers/kiro/` に集約する）と一致する。
中立層 `src/core/` に Kiro 固有の分岐を入れない（steering §2）。

### B. 独自変更を設計文書に記録する

変更ファイルの一覧ではなく、**判断の理由**を `upstream-compatibility.md` に記録する。

- なぜ Claudian の標準実装を採用しなかったか。
- Kiro CLI のどの仕様に対応するためか。
- upstream の設計変更が入ったとき、何を再検証すべきか。
- 将来、upstream の共通機能に置き換えられる可能性はあるか。

### C. 独自変更の縮小も追従作業に含める

Claudian が Kirodian の独自実装と同等の共通機能を提供したら、差分を減らせる。
ただし**差分の削減自体を目的にしない**。Kiro CLI で動作し、既存の設定とセッションが壊れないことを
確認したうえで置き換える。

## 6. 追従 PR の受け入れ基準

積極採用の方針でも、受け入れ基準は必要。満たせば、**upstream との差分がゼロでなくてもリリースしてよい**。
大事なのは差分の量ではなく、意図した挙動と既知の制約を把握していること。

同じチェックリストを [`.github/PULL_REQUEST_TEMPLATE.md`](../../.github/PULL_REQUEST_TEMPLATE.md) の
「Upstream sync」の節に置く。追従 PR では、この節を埋める。

- [ ] 採用した Claudian のバージョンとコミットを記録した（`package.json` の `claudianVersion`、PR 本文、`upstream-compatibility.md`）。
- [ ] 主要な設計変更と、その依存関係を確認した。
- [ ] Kiro CLI の起動・認証・設定・実行フローを検証した。
- [ ] 削除済みプロバイダ（Kiro 以外のすべて）のコードが、意図せず復活していない。
- [ ] 型チェック・Lint・テスト・本番ビルドが成功した。
- [ ] 主要な UI 操作とセッション復元を、手動または自動で確認した。
- [ ] 採用しなかった重要な変更と、その理由を記録した。
- [ ] `upstream-compatibility.md` を更新した。

検証コマンドは、ルートの `AGENTS.md` と `sync-upstream` スキルのとおり。

```bash
npm run typecheck && npm run lint && npm run test && npm run build && npm run check:performance
```

## 7. 本方針の起草時に確認した、既存の資産との差分

この文書は Issue #76 の本文（2026-10 時点）から起こした。実態に合わせて直した点を残す。
次の追従で再確認すること。

| 項目 | Issue 本文 | 実態 | この文書の扱い |
|---|---|---|---|
| 既存プロバイダの確認 | 「Claude Code 対応が壊れていない」 | Claude を含むプロバイダは #83 などで削除済み。保持するのは Kiro のみ | 「削除済みプロバイダが復活していない」に直した |
| 追従ブランチ名 | `sync/claudian-X.Y.Z` | 実績は `chore/sync-upstream-X.Y.Z`（PR #101〜#106） | 実績に合わせた |
| 個別作業のブランチ名 | `feat/*`（既存は `feature/kiro-*`） | steering §5 は `feature/kiro-*`。実際の運用は `feature/<番号>-<slug>`、`fix/<番号>-<slug>` | 実運用に合わせた。steering §5 は変えていない |
| 取り込み元 | `upstream/main` をマージ | スキルは `git merge <upstream-tag>`（段階追従）。cron の Issue 本文は `git merge upstream/main` | タグ単位を正とした |
| 追従の記録先 | PR または `docs/UPSTREAM.md`（cron の Issue 本文） | `docs/UPSTREAM.md` は存在しない | `upstream-compatibility.md` を正とした |
| 週次チェック | 毎週月曜 09:00 JST | スクリプトに時刻の記載は無い | 「週 1 回」とした |
| §7 の v2.3.4→v2.3.12 追従 | #58 の作業計画 | 過去の作業。#87 の段階追従で 2.3.38 まで完了済み | 削除した（記録は `upstream-compatibility.md` と PR #101〜#106 に残る） |
| §8 の成果物 3 点 | 1.0.0 までに整備 | この文書の冒頭の表と §5 に吸収した | 削除した |

cron のスクリプトと Issue 本文の食い違い（取り込み元、記録先）は、リポジトリ外の資産のため
この PR では変更していない。
