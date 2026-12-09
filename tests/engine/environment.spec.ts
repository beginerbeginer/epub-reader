import { expect, test } from '@playwright/test';

// エンジン契約試験（EC）の雛形。foliate-js のアダプタは、Chromium の中で動き、<foliate-view> という
// カスタム要素を使う（スパイク計画書 SP-00）。そのため、ES モジュールとカスタム要素が動くブラウザ環境が、
// 契約試験の前提になる。foliate-js を載せる試験は、foliate-js を取り込むタスク（M0-06）のあとに足す。
test('ES モジュールとカスタム要素が使える @env', async ({ page }) => {
  await page.setContent(`
    <script type="module">
      class Probe extends HTMLElement {}
      customElements.define('x-probe', Probe);
      document.body.dataset.ready = String(customElements.get('x-probe') === Probe);
    </script>
  `);
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
});
