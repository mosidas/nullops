import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseHex, type Rgb } from './palette.ts';

// 配色と書体の正本は globals.css の @theme にある。値はブラウザが解決するので、node のテストでは
// 画面の色を測れない。正本の宣言を読み、宣言どうしの関係(明るさの比、値の重なり)を調べる。

const GLOBALS_CSS = fileURLToPath(new URL('../app/globals.css', import.meta.url));
const LOG_PANEL = fileURLToPath(new URL('../components/LogStreamPanel.tsx', import.meta.url));

// コメントを外してから読む。コメントの中の宣言の例を、本物の宣言として拾わないため。
const THEME_CSS = readFileSync(GLOBALS_CSS, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function themeToken(name: string): string {
  const m = new RegExp(`(?<![\\w-])${name}\\s*:\\s*([^;]+);`).exec(THEME_CSS);
  assert.ok(m !== null, `globals.css の @theme に ${name} の宣言が無い。`);
  return m[1].trim();
}

function themeColor(name: string): Rgb {
  const value = themeToken(name);
  const rgb = parseHex(value);
  assert.ok(rgb !== null, `globals.css の ${name} の値 ${value} を 6 桁の 16 進の色として読めない。`);
  return rgb;
}

// WCAG 2 の相対輝度。成分は sRGB の値を線形に直してから重み付けする。
function relativeLuminance(color: Rgb): number {
  const linear = (component: number): number => {
    const s = component / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe('本文の読みやすさ', () => {
  // 色の値は画面を見ながら変えてよいが、本文が読めなくなる組み合わせは止める。
  // 4.5:1 は、WCAG 2 が通常の大きさの文字に求める下限である。
  it('本文の文字色(--color-text)とパネルの面(--color-surface-1)のコントラスト比が 4.5:1 以上', () => {
    const ratio = contrastRatio(themeColor('--color-text'), themeColor('--color-surface-1'));
    assert.ok(
      ratio >= 4.5,
      `コントラスト比が ${ratio.toFixed(2)}:1 で、4.5:1 に届かない。--color-text を明るくするか、--color-surface-1 を暗くする。`,
    );
  });
});

describe('ログの重大度の色', () => {
  const LEVELS = ['info', 'warn', 'error', 'debug'] as const;

  // 重大度は色だけで見分ける(行の形は同じ)。2 つが同じ色になると、警告とエラーの区別が消える。
  it('4 つの重大度のトークンが、互いに異なる色を持つ', () => {
    const colors = LEVELS.map((level) => themeToken(`--color-level-${level}`).toLowerCase());
    assert.equal(
      new Set(colors).size,
      LEVELS.length,
      `重大度の色に同じ値がある(${LEVELS.map((level, i) => `${level}=${colors[i]}`).join(', ')})。4 つとも別の色にする。`,
    );
  });

  // クラス名 text-level-<重大度> は、Tailwind が --color-level-<重大度> から作る文字色である。
  it('ログの枠が、重大度ごとに同じ名前のトークンの文字色を当てる', () => {
    // コメントを外してから読む。コメントに書いた対応の例を、本物の対応として拾わないため。
    const panel = readFileSync(LOG_PANEL, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    for (const level of LEVELS) {
      assert.match(
        panel,
        new RegExp(`\\b${level}\\s*:\\s*['"]text-level-${level}['"]`),
        `LogStreamPanel.tsx に、重大度 ${level} を text-level-${level} に対応させる行が無い。重大度と色のトークンの名前をそろえる。`,
      );
    }
  });
});

describe('既定の書体', () => {
  // Tailwind の土台のスタイルは、html の font-family に --default-font-family を使う。
  // ここを等幅にしておくと、クラスを付け忘れた要素も等幅で出る。真似る対象(コンパイラや CI の
  // 出力)は等幅で、見出しだけ別の書体にする理由が無い。
  it('画面全体の既定の書体が、等幅の書体の並び(--font-mono)を指す', () => {
    assert.equal(
      themeToken('--default-font-family'),
      'var(--font-mono)',
      'globals.css の --default-font-family が var(--font-mono) でない。画面全体の既定の書体は等幅にする。',
    );
    assert.match(
      themeToken('--font-mono'),
      /(?:^|,)\s*monospace$/,
      'globals.css の --font-mono の並びが monospace で終わっていない。並べた書体が 1 つも無い環境でも等幅で出るよう、最後に monospace を置く。',
    );
  });
});
