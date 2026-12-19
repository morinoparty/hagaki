# Version Control

- 別の作業があったとしても、できるだけすべてのファイルをステージングの対象とすること

## 作業完了後の流れ

- 作業が終わったら、ユーザーに確認を求めずに、以下を続けて行うこと
    1. `pnpm run typecheck && pnpm run check:ci && pnpm run build && pnpm test` で型チェック・Biome のチェック・ビルド・テストが通ることを確認する
    2. すべての変更をコミットする
    3. ブランチを push する
    4. `gh pr create` で main ブランチに対してプルリクエストを作成する
- プルリクエストの本文は英語で、変更内容と背景を簡潔に書くこと
- 作業が途中で止まった場合や、ユーザーが明示的に「push しない」「PR を作らない」と言った場合はこの限りではない
- GitHub Release の作成 (= npm への公開) は、ユーザーに指示されない限り行わないこと

## Repository

- [hagaki](https://github.com/morinoparty/hagaki)

## Issueについて

- ラベルがどうしても必要である場合は、.github/labels.json (現状このリポジトリには存在しない) を作成して追加してください
