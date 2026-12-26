// 端末で利用者に尋ねる(仕様書 §6.7)。
// 1 回の実行で何度か尋ねることがあるため、入力の読み取りは 1 つにまとめて使い回す。
// 尋ねるたびに作り直すと、まとめて入力された行(貼り付け・テストの入力)を取りこぼすため
import readline from 'node:readline';

/** 利用者に尋ねられるか。入力と出力の両方が端末のときだけ尋ねる */
export const canAsk = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);

interface Session {
  prompt: readline.Interface;
  lines: AsyncIterator<string>;
  onKeypress: (text: string | undefined, key: readline.Key | undefined) => void;
}

let session: Session | null = null;

function openSession(): Session {
  if (session) return session;
  const prompt = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    // Esc は矢印キーなどの入力の始まりと同じ文字のため、続きが来ないと分かるまで待ってから Esc とみなす。
    // 既定の 0.5 秒では押してから抜けるまでの間が目立つため、短くする
    escapeCodeTimeout: 100,
  });
  // Ctrl+C や Esc を押されたら、入力を打ち切る
  prompt.on('SIGINT', () => prompt.close());
  const onKeypress = (_text: string | undefined, key: readline.Key | undefined) => {
    if (key?.name === 'escape') prompt.close();
  };
  // readline は、端末からの入力をキー操作に分けて process.stdin に知らせる
  process.stdin.on('keypress', onKeypress);
  session = { prompt, lines: prompt[Symbol.asyncIterator](), onKeypress };
  return session;
}

/**
 * 尋ね終えたら呼ぶ。入力の読み取りを閉じる。
 * 開いたままだと、書き込み中の Ctrl+C がプロセスを止めずに読み取りの側で受け取られてしまうため、書き込む前に必ず呼ぶ
 */
export function closePrompts(): void {
  if (!session) return;
  process.stdin.off('keypress', session.onKeypress);
  session.prompt.close();
  session = null;
}

/**
 * 1 行の答えを読む。Esc・Ctrl+C・入力の終わり(Ctrl+D)なら、キャンセルとして null を返す。
 * 一度キャンセルされたら、以後もすべて null を返す
 */
async function askLine(question: string): Promise<string | null> {
  const { prompt, lines } = openSession();
  prompt.setPrompt(question);
  prompt.prompt();
  const { value, done } = await lines.next();
  if (done) {
    // 改行されていないため、続くメッセージを次の行から出す
    console.log('');
    return null;
  }
  return value.trim();
}

// 選択肢にない答えのときに示す番号の並び(例: 1, 2, or 3)
const formatChoiceNumbers = (count: number) =>
  new Intl.ListFormat('en', { type: 'disjunction' }).format(Array.from({ length: count }, (_, index) => String(index + 1)));

/** 番号で選ばせる選択肢 */
export interface Choice<T> {
  value: T;
  label: string;
  /** 表示名の下に出す説明 */
  description?: string;
}

/**
 * 選択肢を表示し、番号で選ばせる。Enter だけなら defaultValue を選ぶ。キャンセルなら null を返す。
 * 選択肢にない答えなら、尋ね直す
 */
export async function chooseByNumber<T>(
  choices: readonly Choice<T>[],
  { question, defaultValue }: { question: string; defaultValue: NoInfer<T> },
): Promise<T | null> {
  for (const [index, { label, description }] of choices.entries()) {
    console.log(`  ${index + 1}) ${label}`);
    if (description) console.log(`     ${description}`);
  }
  console.log('');
  const defaultNumber = choices.findIndex(({ value }) => value === defaultValue) + 1;
  for (;;) {
    const answer = await askLine(`? ${question} [1-${choices.length}] (default: ${defaultNumber}): `);
    if (answer === null) return null;
    if (answer === '') return defaultValue;
    const choice = choices.find((_, index) => String(index + 1) === answer);
    if (choice) return choice.value;
    console.log(`Please enter ${formatChoiceNumbers(choices.length)}.`);
  }
}

/** y/N で答えさせる。Enter だけなら No。キャンセルなら null を返す */
export async function askYesNo(question: string): Promise<boolean | null> {
  for (;;) {
    const answer = await askLine(`? ${question} [y/N]: `);
    if (answer === null) return null;
    if (/^(y|yes)$/i.test(answer)) return true;
    if (answer === '' || /^(n|no)$/i.test(answer)) return false;
    console.log('Please answer y or n.');
  }
}

/** expected を打ち込ませる。一致すれば true、Enter だけかキャンセルなら false を返す。違えば尋ね直す */
export async function askToType(expected: string, question: string): Promise<boolean> {
  for (;;) {
    const answer = await askLine(`? ${question}: `);
    if (answer === null || answer === '') return false;
    if (answer === expected) return true;
    console.log(`Type "${expected}", or press Enter to cancel.`);
  }
}
