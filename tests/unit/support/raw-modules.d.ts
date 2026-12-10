// Vite の `?raw`（ファイルの中身を、文字列として読む）の型。tsconfig.web.json は、`types: []` で、vite/client の型を
// 読まないので、ここで、使う分だけ宣言する。試験が、CSS を読むために使う（tokens.css の値の確かめ）。
declare module '*?raw' {
  const content: string;
  export default content;
}
