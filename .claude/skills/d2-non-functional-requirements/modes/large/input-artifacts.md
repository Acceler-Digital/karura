| 成果物のパス | 重要度 | 内容 |
|---|---|---|
| `docs/D1.business-requirements/business-requirement-document.md` | 重要 | BRD(**目標数値・制約の一次ソース**。§KPIが可用性・性能の目標値、§対象ユーザーが利用者規模、§予算の制約がレベル値のトレードオフ判断の分母、§スケジュールの制約が移行性の全メトリクス、§法務・コンプライアンス・人事的制約がセキュリティの前提) |
| `docs/D1.business-requirements/product-requirement-document.md` | 重要 | PRD(**対象システムの責務境界・利用形態の定義元**。§プロダクト概要・§利用形態が対象範囲、§制約事項が各レベル値の上限、§受け入れ基準が非機能の検証条件) |
| `docs/D1.business-requirements/domain-requirements/*.md` | 重要 | ドメイン要求仕様書群(ドメイン共通要求仕様書を含む)。**横断的な要求であるドメイン共通要求仕様書の §非機能要求(`DOM-COMMON-NFR-*`)が本書の直接の親**。§セキュリティ要求(`DOM-COMMON-SEC-*` / `DOM-COMMON-SEC-DATA-*`)・§法務・コンプライアンス要求(`DOM-COMMON-REG-*`)がセキュリティ大項目の根拠。統制・証跡管理ドメイン(`DOM-AUDIT-*`)が運用・保守性(ログ保存・権限棚卸)の根拠 |
| `docs/D2.system-requirements/external-system-list.md` | 重要 | 外部システム一覧(**可用性・障害時運用・互換性の適用範囲の定義元**。`EXT-*`ごとに停止時の業務影響・縮退可否・更改耐性の水準が決まる) |
| `docs/D2.system-requirements/function-list.md` | 重要 | 機能一覧(**性能目標値・可用性を特定機能に限定して適用する場合の参照先**。`FUNC-*`を関連IDに引く) |
| `docs/D2.system-requirements/conceptual-data-model.md` | 重要 | 概念データモデル(**システムが保有するデータの種類の定義元**。データ量の見積もりとデータ移行の対象を、保有区分が本システムのエンティティから引く) |
| `docs/D2.system-requirements/c4-level1-system-context.md` | 重要 | C4モデル レベル1(**システム境界と直接利用アクターの定義元**。利用者数・同時アクセス数の母数、および外部インターフェース点の一覧) |
