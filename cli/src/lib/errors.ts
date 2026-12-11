// 利用者に示す失敗の形(仕様書 §9.1)

/**
 * 利用者に示す失敗。CLI は message を「Error: 」に続けて 1 行目に出し、details を続く行に出す。
 * 最後の行では、導入先をどうしたか(changed なら一部を変えた、でなければ何も変えていない)を示す
 */
export class KaruraError extends Error {
  readonly details: readonly string[];
  readonly changed: boolean;

  constructor(message: string, details: readonly string[] = [], { changed = false } = {}) {
    super(message);
    this.details = details;
    this.changed = changed;
  }
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
