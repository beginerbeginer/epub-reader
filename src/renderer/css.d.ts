// CSS の読み込み（`import './styles/index.css'`）に、型の宣言を与える。CSS は、Vite が処理する。
// TypeScript 6 は、副作用だけの import にも、宣言を求める（noUncheckedSideEffectImports）。
//
// あえてやらなかったこと：`vite/client` の型を読み込むこと。tsconfig.web.json は、`types: []` で、ブラウザ向けの
// コードに、余計な全域の宣言（`import.meta.env`、画像の読み込みなど）を入れない。必要な宣言を、必要なときに足す。
declare module '*.css';
