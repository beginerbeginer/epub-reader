import { createRoot } from 'react-dom/client';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('#root が見つからない');
}

createRoot(container).render(<h1 data-testid="hello">Hello</h1>);
