// コマンドの終わり方。終了コードと、使い方の誤り・キャンセルの示し方

export const EXIT_CODE = { SUCCESS: 0, FAILURE: 1, USAGE_ERROR: 2 } as const;
export const CANCELED = 'Canceled. Nothing was changed.';

/** 使い方の誤り。終了コード 2 で終え、ヘルプの見方を示す */
export class UsageError extends Error {}
