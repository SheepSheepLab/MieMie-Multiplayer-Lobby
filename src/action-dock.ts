// Copyright (C) 2026 SheepSheepLab
// SPDX-License-Identifier: GPL-3.0-or-later

export function actionDock(actions: string, navigation = '') {
  return `<footer class="mm-lobby-dock">
    <div class="mm-lobby-dock-shell">
      <div class="mm-lobby-dock-actions">${actions}</div>
      ${navigation}
    </div>
  </footer>`;
}

export function updateDockOverflow(rail: HTMLElement) {
  rail.dataset.before = String(rail.scrollLeft > 1);
  rail.dataset.after = String(rail.scrollWidth - rail.clientWidth - rail.scrollLeft > 1);
}
