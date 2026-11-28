const erosionDelay = 150;
const erosionDuration = 1800;
const duration = erosionDelay + erosionDuration + 60;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const smooth = (value: number) => value * value * (3 - 2 * value);

function grain(x: number, y: number) {
  const hash = Math.imul(x ^ 0x1a2b, 0x45d9f3b) ^ Math.imul(y ^ 0x3c4d, 0x27d4eb2d);
  return ((Math.imul(hash ^ (hash >>> 15), 0x165667b1) >>> 0) / 4294967295);
}

function noise(x: number, y: number, size: number) {
  const ix = Math.floor(x / size), iy = Math.floor(y / size);
  const u = smooth(x / size - ix), v = smooth(y / size - iy);
  const a = grain(ix, iy), b = grain(ix + 1, iy);
  const c = grain(ix, iy + 1), d = grain(ix + 1, iy + 1);
  return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
}

function paintSeal(context: CanvasRenderingContext2D, bounds: DOMRect, rim: number, borderColor: string, lit = false) {
  const { width, height } = bounds;
  context.setTransform(context.canvas.width / width, 0, 0, context.canvas.height / height, 0, 0);
  context.fillStyle = borderColor;
  context.fillRect(0, 0, width, height);

  const x = width / 2, y = height / 2;
  const ceramic = context.createLinearGradient(0, rim, 0, height - rim);
  ceramic.addColorStop(0, '#28333b');
  ceramic.addColorStop(.07, '#1d2934');
  ceramic.addColorStop(.49, '#131e29');
  ceramic.addColorStop(1, '#0c151f');
  context.fillStyle = ceramic;
  context.fillRect(rim, rim, width - 2 * rim, height - 2 * rim);

  const reflection = context.createRadialGradient(x, y, 4, x, y, Math.min(115, width / 3));
  reflection.addColorStop(0, lit ? '#8f5b245e' : '#2b59604f');
  reflection.addColorStop(1, '#00000000');
  context.fillStyle = reflection;
  context.fillRect(rim, rim, width - 2 * rim, height - 2 * rim);

  for (const direction of [-1, 1]) {
    const outer = direction * (x - 13);
    const line = context.createLinearGradient(x, 0, x + outer, 0);
    line.addColorStop(0, '#9f8b63a1');
    line.addColorStop(.5, '#66717055');
    line.addColorStop(1, '#66717000');
    context.strokeStyle = line;
    context.lineWidth = .8;
    context.beginPath();
    context.moveTo(x + direction * 18, y - 4);
    context.lineTo(x + direction * 38, y - 4);
    context.lineTo(x + direction * 43, y);
    context.lineTo(x + outer, y);
    context.stroke();
  }

  // Put the lit emblem on the ceramic so the same noise can dissolve both.
  context.translate(x, y);
  context.lineWidth = .9;
  context.strokeStyle = lit ? '#ffd482' : '#a28e65';
  context.fillStyle = lit ? '#45301e' : '#101b24';
  context.beginPath();
  context.moveTo(0, -12);
  context.lineTo(14, 0);
  context.lineTo(0, 12);
  context.lineTo(-14, 0);
  context.closePath();
  context.fill();
  if (lit) {
    context.shadowColor = '#f5a83c';
    context.shadowBlur = 9;
  }
  context.stroke();
  context.fillStyle = lit ? '#ffe1a1' : '#658e91';
  context.beginPath();
  context.moveTo(0, -7);
  context.lineTo(4, 0);
  context.lineTo(0, 7);
  context.lineTo(-4, 0);
  context.closePath();
  context.fill();
  context.shadowBlur = 0;
  context.strokeStyle = lit ? '#fff4cc' : '#bdab7f';
  context.beginPath();
  context.moveTo(-4, 0);
  context.lineTo(4, 0);
  context.stroke();
  context.resetTransform();
}

export function createOpeningMaterial(host: Window, panel: HTMLElement) {
  const document = panel.ownerDocument;
  const canvas = document.createElement('canvas');
  canvas.className = 'mm-opening-material';
  canvas.setAttribute('aria-hidden', 'true');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const resize = new ResizeObserver(() => {
    paintDormant();
    if (prepared) prepare();
  });
  let request = 0;
  let observing = false;
  let landed: HTMLElement | undefined;
  let prepared: ReturnType<typeof prepareSurface>;

  function stop() {
    if (request) host.cancelAnimationFrame(request);
    request = 0;
    resize.disconnect();
    observing = false;
    canvas.remove();
    landed?.remove();
    landed = undefined;
    prepared = undefined;
    panel.removeAttribute('data-opening-impact');
  }

  function paintDormant() {
    if (!context || !panel.isConnected || !panel.hasAttribute('data-dormant')) return;
    const bounds = panel.getBoundingClientRect();
    const { width, height } = bounds;
    if (width < 56 || height < 20) return;
    const scale = Math.min(1, 1440 / width, 520 / height);
    const pixelWidth = Math.round(width * scale), pixelHeight = Math.round(height * scale);
    if (!canvas.isConnected || canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      const style = host.getComputedStyle(panel);
      paintSeal(context, bounds, parseFloat(style.borderTopWidth), style.borderTopColor);
      if (!canvas.isConnected) panel.prepend(canvas);
    }
  }

  function sync() {
    if (request) {
      if (panel.isConnected) attachReveal();
      return;
    }
    if (!panel.isConnected || !panel.hasAttribute('data-dormant')) {
      if (observing) stop();
      return;
    }
    if (!observing) {
      observing = true;
      resize.observe(panel);
    }
    paintDormant();
  }

  function attachReveal() {
    if (!canvas.isConnected) panel.append(canvas);
    if (landed && !landed.isConnected) panel.append(landed);
  }

  function prepareSurface(bounds: DOMRect) {
    const scale = Math.min(1, 860 / bounds.width, 192 / bounds.height);
    const buffer = document.createElement('canvas');
    const width = buffer.width = Math.round(bounds.width * scale);
    const height = buffer.height = Math.round(bounds.height * scale);
    const surfaceContext = buffer.getContext('2d', { willReadFrequently: true });
    if (!surfaceContext) return;
    const centerX = bounds.width / 2;
    const centerY = bounds.height / 2;
    const style = host.getComputedStyle(panel);
    const rim = parseFloat(style.borderTopWidth);
    const sealEdge = style.getPropertyValue('--mm-seal-edge').trim();
    paintSeal(surfaceContext, bounds, rim, sealEdge);

    const gameButton = panel.querySelector('.mm-game-entry')?.getBoundingClientRect();
    const clearance = 2;
    const entry = gameButton?.width && gameButton.height ? {
      left: gameButton.left - bounds.left - clearance,
      right: gameButton.right - bounds.left + clearance,
      top: gameButton.top - bounds.top - clearance,
      bottom: gameButton.bottom - bounds.top + clearance,
    } : null;
    const surface = surfaceContext.getImageData(0, 0, width, height).data;
    paintSeal(surfaceContext, bounds, rim, sealEdge, true);
    const charged = surfaceContext.getImageData(0, 0, width, height).data;
    const frame = surfaceContext.createImageData(width, height);
    const thresholds = new Float32Array(width * height);
    const grainLight = new Float32Array(width * height);
    for (let y = 0, i = 0; y < height; y++) {
      const localY = (y + .5) * bounds.height / height;
      for (let x = 0; x < width; x++, i++) {
        const localX = (x + .5) * bounds.width / width;
        if (entry && localX >= entry.left && localX <= entry.right && localY >= entry.top && localY <= entry.bottom) {
          surface[i * 4 + 3] = 0;
          continue;
        }
        const coarse = noise(localX + 72, localY + 24, 62);
        const ripple = noise(localX - 15, localY + 54, 22);
        const detail = noise(localX, localY, 6);
        const grit = noise(localX + 11, localY, 2.4);
        const surfaceThreshold = .08 + .45 * coarse + .23 * ripple + .11 * detail + .032 * grit;
        const diamondDistance = Math.abs(localX - centerX) / 15 + Math.abs(localY - centerY) / 13;
        const emblem = 1 - smooth(clamp((diamondDistance - .9) / 1.6));
        const emblemThreshold = .71 + .12 * ripple + .025 * detail;
        thresholds[i] = surfaceThreshold + (emblemThreshold - surfaceThreshold) * emblem;
        grainLight[i] = .62 * detail + .38 * grit;
      }
    }
    frame.data.set(surface);
    return { bounds, width, height, surface, charged, frame, thresholds, grainLight };
  }

  function prepare() {
    if (!context || document.hidden || host.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const bounds = panel.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    if (!prepared || prepared.bounds.width !== bounds.width || prepared.bounds.height !== bounds.height) {
      prepared = prepareSurface(bounds);
    }
    return prepared;
  }

  function reveal(light: HTMLElement, settled: () => void) {
    // Prepare the noise while the dialogue is open, off the flight's final frame.
    const field = prepare();
    stop();
    if (!context || !field) return;
    const { width, height, surface, charged, frame, thresholds, grainLight } = field;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;

    const pixels = frame.data;
    const started = host.performance.now();
    const tick = (now: number) => {
      if (!panel.isConnected || now - started >= duration) {
        stop();
        settled();
        return;
      }
      attachReveal();
      const elapsed = now - started;
      const transfer = smooth(clamp(elapsed / 220));
      const glow = 1 - (1 - transfer) ** 2;
      if (landed) {
        landed.style.opacity = String(1 - transfer);
        if (transfer === 1) {
          landed.remove();
          landed = undefined;
        }
      }
      const erosion = clamp((elapsed - erosionDelay) / erosionDuration);
      pixels.set(surface);
      for (let i = 0, offset = 0; i < thresholds.length; i++, offset += 4) {
        if (surface[offset + 3] === 0) continue;
        const edge = thresholds[i] - erosion;
        if (edge < -.11) {
          pixels[offset + 3] = 0;
          continue;
        }
        const grain = grainLight[i];
        const oldSurface = smooth(clamp((edge + .013) / .052));
        const hot = smooth(clamp(1 - Math.abs(edge - .007) / (.022 + grain * .012)));
        const bloom = smooth(clamp(1 - Math.abs(edge + .014) / .071));
        const heat = clamp(hot * .77 + bloom * (.16 + grain * .22));
        const cold = oldSurface * (1 - heat);
        const alpha = cold + heat;
        if (alpha < .002) {
          pixels[offset + 3] = 0;
          continue;
        }
        const red = surface[offset] + (charged[offset] - surface[offset]) * glow;
        const green = surface[offset + 1] + (charged[offset + 1] - surface[offset + 1]) * glow;
        const blue = surface[offset + 2] + (charged[offset + 2] - surface[offset + 2]) * glow;
        pixels[offset] = (red * cold + (208 + hot * 47 + grain * 22) * heat) / alpha;
        pixels[offset + 1] = (green * cold + (120 + hot * 102 + grain * 25) * heat) / alpha;
        pixels[offset + 2] = (blue * cold + (34 + hot * 146 + grain * 30) * heat) / alpha;
        pixels[offset + 3] = alpha * 255;
      }
      context.putImageData(frame, 0, 0);
      request = host.requestAnimationFrame(tick);
    };
    landed = light;
    landed.style.opacity = '1';
    panel.setAttribute('data-opening-impact', '');
    context.putImageData(frame, 0, 0);
    attachReveal();
    request = host.requestAnimationFrame(tick);
  }

  return { prepare, reveal, stop, sync };
}
