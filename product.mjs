// Product display metadata. Protocol and persisted identities are maintained separately.
export const PRODUCT_IDENTITY = Object.freeze({
  name: '咩咩联机大厅',
  scriptId: '4f0fd529-265d-47ba-9001-07ab3b830b2b',
  englishName: 'MieMie Multiplayer Lobby',
  launcherName: '咩咩联机大厅',
  author: 'SheepSheep',
  repository: 'https://github.com/SheepSheepLab/MieMie-Multiplayer-Lobby',
  packageName: 'miemie-multiplayer-lobby',
  artifactPrefix: 'MieMie-Multiplayer-Lobby',
});

export function isProductVersion(version) {
  return typeof version === 'string' && version === version.trim()
    && /^(0|[1-9]\d*)\.[0-9]\.[0-9]$/.test(version);
}
