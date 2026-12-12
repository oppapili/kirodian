---
inclusion: always
---

# Kirodian 開発方針

Kirodian は [Claudian](https://github.com/YishenTu/claudian) の Fork である。この文書は
Kirodian に固有の開発方針を定める。Claudian 由来の規約は `AGENTS.md` およびスコープ別
`AGENTS.md` に従う。矛盾する場合はこの文書が優先される。

## 1. プロジェクトの位置付け

Kirodian は Claudian の Fork として開発する。目的は次の一文に集約される。

> Claudian の Obsidian 上での AI Agent 体験を維持しつつ、Kiro CLI を利用可能にすること。

完全な別実装は作らない。Claudian を upstream として継続的に取り込む。

```text
Claudian (upstream)
       │  upstream changes
       ↓
   Kirodian ── Kiro CLI 対応
```

## 2. 設計原則: 作り直しではなく Provider 追加

Kiro CLI 対応は「Claudian を作り直す」のではなく、
「Claudian に Kiro CLI という新しい Agent backend を追加する」形で実装する。

- Kiro プロバイダは `src/providers/kiro/` に隔離する。
- Kiro CLI は ACP (`kiro-cli acp`, JSON-RPC over stdio) で接続する。共有 ACP 層
  (`src/providers/acp/`) を再利用する。Kiro プロバイダの実装は当初 Grok プロバイダを
  雛形として作られたが、fork 由来プロバイダのソースを保持しない方針（§4）のため、
  Grok を含む他プロバイダのソースは削除済み／削除対象である。
- Kirodian が保持するプロバイダは `src/providers/kiro/` のみとする（§4）。
- プロバイダ登録は `src/providers/index.ts` と `src/providers/defaultProviderConfigs.ts`
  で行い、Claudian 中立層 (`src/core/`) には Kiro 固有の分岐を持ち込まない。中立層は
  プロバイダに依存しない汎用レジストリとして保ち、upstream の中立層変更をそのまま
  追従できる状態を維持する。

## 3. バージョニング

Claudian とは独立したバージョン番号を持つ。初期リリースは `v0.1.0` から開始し、
正式版として十分安定した段階で `v1.0.0` とする。SemVer に従う。

各 Release および README で upstream の対応バージョンを明示する。

```text
Kirodian v0.1.0
Based on Claudian v2.2.6
```

これにより Kirodian 自身のバージョンと upstream Claudian のバージョンを明確に分離する。

## 4. upstream への追従

Claudian を `upstream` remote に設定し、更新を定期的に取り込む。

```bash
git remote add upstream https://github.com/YishenTu/claudian.git
git fetch upstream --tags
git merge upstream/main
```

Claudian の更新を取り込むことを前提とした開発構造を維持する。

追従の方針の詳細（変更の分類と採用基準、ブランチ運用、追従頻度、週次チェック cron との
役割分担、追従 PR の受け入れ基準）は
[`docs/architecture/upstream-fork-policy.md`](../../docs/architecture/upstream-fork-policy.md)
を正（Single Source of Truth）とする。追従ごとの設計差分と判断の記録は
[`docs/architecture/upstream-compatibility.md`](../../docs/architecture/upstream-compatibility.md)
に残す。手順は `.kiro/skills/sync-upstream/SKILL.md` に従う。この節と食い違う場合は、
docs 側を確認して、この節を直す。

### 追従の基本姿勢: commit ではなく「変更の意図」を追う

upstream のマージは **commit をそのまま取り込む作業ではない**。各変更の**意図**を読み、
Kirodian 側の実装（Kiro プロバイダ中心の構成）にぶつけて、意図を満たす形で反映する。

- **Provider でない部分**（中立層 `src/core/`、`src/features/`、`src/style/`、UI、i18n、
  ビルド設定、共有 ACP 層 `src/providers/acp/`）は、Kirodian でもそのまま流用可能なため
  **追従する**。upstream の改善・バグ修正・設計変更はここで取り込む。
- **Provider 固有の変更**は、そのプロバイダのソースを Kirodian が保持しないため
  **そのまま取り込まない**。ただし変更の**意図**（例: ACP の利用方法、ライフサイクル整理、
  セキュリティ fix）に Kiro プロバイダへ流用できる設計思想があれば、その差分を参考に
  Kiro 側へ反映する。当該プロバイダのソースそのものを取り込むわけではない。

### プロバイダ保持方針: Kiro のみ

Kirodian が保持するプロバイダは **`src/providers/kiro/` のみ**とする。claude を含む
fork 由来のプロバイダのソースは保持しない。

- **claude**: fork 元のメインサポートプロバイダだったが、Kiro 専用プラグインという
  プロダクト方針上、**ソースは削除する**（Claude だけのために実装を維持しない）。
  upstream の claude 変更も、上記「変更の意図を追う」に従い、Provider でない部分の
  改善のみ取り込み、claude プロバイダ固有部分は取り込まない。
- **他プロバイダ (codex / grok / opencode / pi)**: 同様にソースを保持しない。

この削除作業自体は issue #83 で扱う。削除完了後は `src/providers/` に acp と kiro の
みが残る構成になる。

## 5. Kiro 固有変更の分離

Claudian 本体への変更と Kiro CLI 対応の変更を Git 上でも論理的に分離する。
upstream マージ時の衝突を最小化し、将来の還元を容易にするため、Kiro 固有実装は
できるだけ独立したファイル・ディレクトリに閉じ込める。

- Kiro 固有ロジック: `src/providers/kiro/` に集約する。
- 共有層への変更が避けられない場合は、その理由をコミットメッセージに明記する。
- 作業ブランチは `feature/kiro-*` を用いる。
- 新規ブランチは必ず最新 `origin/main` から分岐し、ユニットテストを最終的に通すときも
  最新 `main` に追従した状態で実行する（原則 merge、`workflow.md` の「ブランチと最新
  main への追従」に従う）。本リポジトリは複数 PR が並走しやすく、先行マージを取り込まない
  ままのテスト成功は統合後の破綻につながるため、特に徹底する。

## 6. 開発の優先順位

1. Claudian の既存機能を維持する。
2. Kiro CLI を Claudian の Provider として統合する。
3. Kiro CLI 固有の Session 操作を実装する。
4. Kiro CLI の出力・イベントを Claudian UI へ適切に変換する。
5. 必要に応じて Kiro 固有機能を追加する。

## 7. 将来的な方向性

Kirodian で先行して Kiro CLI 対応を実装し、十分成熟したら Claudian 本家への PR として
還元する可能性を残す。そのため Kiro 固有実装は独立した構造を保つ。

```text
Claudian
   ↑  Kiro 対応を還元
Kirodian
```

## 8. 反映前の fork-policy レビュー

`git push` の前に、各コミットが **この文書全体（§1-7）に沿っているか** 必ずレビューする。
サブエージェントに実装を委譲した場合も、親が push 前にこのレビューを行う。

- **Provider 追加の原則（§2）**: 中立層（`src/core/`）に Kiro 固有の分岐を持ち込んで
  いないか。既存プロバイダの挙動を変えていないか。
- **バージョニング（§3）**: バージョンに関わる変更なら SemVer と「Based on」の整合が
  取れているか。
- **Kiro 固有変更の分離（§5）**: 各コミットが `src/providers/kiro/` 外（`src/core/`,
  `src/features/`, `src/style/`, ビルド設定等の共有層）に触れていないか
  `git show --stat <commit>` で監査する。触れている場合は、そのコミットメッセージ本文に
  「なぜ共有層変更が必要か」「他プロバイダに影響しない中立的変更か」を明記する
  （1 行メッセージで済ませない）。明記が漏れていたら、HEAD なら `git commit --amend`、
  feature ブランチなら `--force-with-lease` で修正してから push する。
- **還元可能性（§7）**: Kiro 固有実装が独立した構造を保ち、将来 upstream へ切り出せる
  形になっているか。

## 一言でまとめると

Kirodian は Claudian の Kiro CLI 対応 Fork。バージョンは独立して `v0.1.0` から開始し、
Claudian を upstream として追従。Kiro 固有の変更を分離して実装し、将来的には Claudian
本家への還元も可能な構造にする。
