/**
 * Dedicated Flying Product-to-Cart Animation & Cart Quantity Utilities.
 *
 * Uses Web Animations API + GPU-composited transform/opacity inside an isolated
 * fixed overlay layer (`pointer-events: none`) so page layout, scrollbars, and
 * surrounding elements are NEVER shifted.
 *
 * Supports:
 * - Real product images (preserving aspect ratio with `object-contain`)
 * - Graceful package-icon fallback when a product has no image
 * - Quadratic Bézier curved motion path adapted to RTL/LTR & any viewport size
 * - Rapid concurrent multi-product additions with automatic DOM cleanup
 * - `prefers-reduced-motion: reduce` compliance
 * - Cart icon bounce & red counter badge pop on arrival
 */

export interface CartPieceItemLike {
  quantity: number;
  unitFactor?: number;
}

const round3 = (n: number): number => Math.round((Number(n) || 0) * 1000) / 1000;

/**
 * Pure helper computing total pieces in cart (sum of quantities across all rows,
 * NOT the number of distinct SKUs).
 */
export function computeCartTotalPieces(items: ReadonlyArray<CartPieceItemLike> | null | undefined): number {
  if (!Array.isArray(items) || items.length === 0) return 0;
  let sum = 0;
  for (const item of items) {
    const qty = Number(item?.quantity);
    if (Number.isFinite(qty) && qty > 0) {
      sum += qty;
    }
  }
  return round3(sum);
}

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface CurvedFlightKeyframe {
  offset: number;
  transform: string;
  opacity: number;
}

export interface CurvedFlightPlan {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  controlX: number;
  controlY: number;
  sizePx: number;
  durationMs: number;
  easing: string;
  keyframes: CurvedFlightKeyframe[];
}

/**
 * Pure helper computing a quadratic Bézier flight path from a product image rect
 * to the visible cart icon rect. Respects RTL/LTR and keeps the arc inside the viewport.
 */
export function computeCurvedFlightPlan(
  originRect: RectLike,
  targetRect: RectLike,
  options?: {
    isRtl?: boolean;
    viewportWidth?: number;
    viewportHeight?: number;
    durationMs?: number;
  }
): CurvedFlightPlan {
  const startX = originRect.left + originRect.width / 2;
  const startY = originRect.top + originRect.height / 2;
  const endX = targetRect.left + targetRect.width / 2;
  const endY = targetRect.top + targetRect.height / 2;

  const vw = options?.viewportWidth ?? 390;
  const vh = options?.viewportHeight ?? 844;
  const isRtl = options?.isRtl !== false;

  const baseSize = Math.max(44, Math.min(82, Math.min(originRect.width || 64, originRect.height || 64)));
  const dx = endX - startX;
  const dy = endY - startY;
  const distance = Math.hypot(dx, dy);

  // Lift arc upwards smoothly and nudge horizontally for a natural curved throw
  const arcLift = Math.max(70, Math.min(180, distance * 0.28 + 45));
  const lateralOffset = (isRtl ? -1 : 1) * Math.min(54, Math.max(18, Math.abs(dx) * 0.14));
  const rawControlX = (startX + endX) / 2 + lateralOffset;
  const rawControlY = Math.min(startY, endY) - arcLift;

  const controlX = Math.max(24, Math.min(vw - 24, rawControlX));
  const controlY = Math.max(24, Math.min(vh - 24, rawControlY));

  const durationMs = Math.max(600, Math.min(800, options?.durationMs ?? 700));
  const steps = 10;
  const keyframes: CurvedFlightKeyframe[] = [];

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const oneMinus = 1 - t;
    // Quadratic Bézier B(t) = (1-t)^2 P0 + 2(1-t)t P1 + t^2 P2
    const x = oneMinus * oneMinus * startX + 2 * oneMinus * t * controlX + t * t * endX;
    const y = oneMinus * oneMinus * startY + 2 * oneMinus * t * controlY + t * t * endY;

    // Slight lift pop at launch, smooth shrink down to cart icon size
    const scale =
      t < 0.14
        ? 1 + (t / 0.14) * 0.08
        : Math.max(0.22, 1.08 - ((t - 0.14) / 0.86) * 0.86);

    const opacity = t < 0.78 ? 0.98 : Math.max(0, 0.98 * (1 - (t - 0.78) / 0.22));
    const rotateDeg = (isRtl ? -1 : 1) * t * 10;

    const tx = Math.round((x - startX) * 10) / 10;
    const ty = Math.round((y - startY) * 10) / 10;
    const s = Math.round(scale * 1000) / 1000;
    const o = Math.round(opacity * 1000) / 1000;
    const r = Math.round(rotateDeg * 10) / 10;

    keyframes.push({
      offset: Math.round(t * 1000) / 1000,
      transform: `translate3d(${tx}px, ${ty}px, 0) scale(${s}) rotate(${r}deg)`,
      opacity: o,
    });
  }

  return {
    startX,
    startY,
    endX,
    endY,
    controlX,
    controlY,
    sizePx: Math.round(baseSize),
    durationMs,
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    keyframes,
  };
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const FLY_LAYER_ID = 'tejarty-fly-cart-layer';
const MAX_CONCURRENT_FLIGHTS = 10;
let activeFlights = 0;

function ensureFlyLayer(): HTMLElement | null {
  if (typeof document === 'undefined' || !document.body) return null;
  let layer = document.getElementById(FLY_LAYER_ID);
  if (!layer) {
    layer = document.createElement('div');
    layer.id = FLY_LAYER_ID;
    layer.setAttribute('aria-hidden', 'true');
    layer.style.position = 'fixed';
    layer.style.inset = '0';
    layer.style.pointerEvents = 'none';
    layer.style.zIndex = '120';
    layer.style.overflow = 'hidden';
    document.body.appendChild(layer);
  }
  return layer;
}

/**
 * Finds the currently visible cart navigation target element (preferring the
 * Bottom Navigation cart icon on mobile, and the single visible nav cart item on desktop).
 */
export function findVisibleCartNavTarget(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const candidates = Array.from(document.querySelectorAll<HTMLElement>('[data-cart-nav-target="true"]'));
  for (const el of candidates) {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return el;
    }
  }
  return null;
}

/**
 * Finds the best product image origin rect from a clicked element inside a product card or modal.
 */
export function resolveProductOriginFromElement(
  triggerEl: HTMLElement | null | undefined,
  fallbackImageUrl?: string
): { rect: DOMRect | null; imageUrl: string } {
  if (!triggerEl) {
    return { rect: null, imageUrl: fallbackImageUrl || '' };
  }
  const container =
    triggerEl.closest('[data-product-card="true"]') ||
    triggerEl.closest('[data-product-modal="true"]') ||
    triggerEl.closest('[data-offer-product-row="true"]');
  const imgEl = container?.querySelector<HTMLImageElement>('img[data-product-image="true"], img');
  if (imgEl) {
    const imgRect = imgEl.getBoundingClientRect();
    if (imgRect.width > 0 && imgRect.height > 0) {
      return {
        rect: imgRect,
        imageUrl: imgEl.currentSrc || imgEl.src || fallbackImageUrl || '',
      };
    }
  }
  const triggerRect = triggerEl.getBoundingClientRect();
  return {
    rect: triggerRect.width > 0 && triggerRect.height > 0 ? triggerRect : null,
    imageUrl: fallbackImageUrl || '',
  };
}

function pulseClass(el: HTMLElement | null, className: string, durationMs = 420): void {
  if (!el) return;
  el.classList.remove(className);
  // Trigger reflow so rapid consecutive arrivals restart the bounce cleanly
  void el.offsetWidth;
  el.classList.add(className);
  window.setTimeout(() => {
    el.classList.remove(className);
  }, durationMs);
}

/**
 * Smooth bounce on the visible cart icon and pop on its red counter badge.
 */
export function triggerCartIconBounce(): void {
  if (prefersReducedMotion()) return;
  const target = findVisibleCartNavTarget();
  if (!target) return;
  const iconWrap = target.querySelector<HTMLElement>('[data-cart-icon-wrap="true"]') || target;
  const badgeEl = target.querySelector<HTMLElement>('[data-cart-badge="true"]');
  pulseClass(iconWrap, 'tejarty-cart-bounce', 440);
  pulseClass(badgeEl, 'tejarty-badge-pop', 360);
}

function isSafeImageSrc(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  return (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('blob:')
  );
}

function buildPackageFallbackSvg(): SVGSVGElement {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '28');
  svg.setAttribute('height', '28');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', '#E8B838');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');

  const path1 = document.createElementNS(svgNS, 'path');
  path1.setAttribute('d', 'M16.5 9.4 7.55 4.24');
  const path2 = document.createElementNS(svgNS, 'path');
  path2.setAttribute('d', 'M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z');
  const path3 = document.createElementNS(svgNS, 'path');
  path3.setAttribute('d', 'M3.27 6.96 12 12.01l8.73-5.05');
  const path4 = document.createElementNS(svgNS, 'path');
  path4.setAttribute('d', 'M12 22.08V12');

  svg.appendChild(path1);
  svg.appendChild(path2);
  svg.appendChild(path3);
  svg.appendChild(path4);
  return svg;
}

export interface LaunchFlyingProductParams {
  originRect?: RectLike | null;
  imageUrl?: string | null;
  isRtl?: boolean;
  onArrive?: () => void;
}

/**
 * Launches a real curved flying clone of the product image from `originRect`
 * directly into the visible cart icon in the navigation bar.
 * Always cleans up its DOM node after completion or cancellation.
 */
export function launchFlyingProductToCart({
  originRect,
  imageUrl,
  isRtl = true,
  onArrive,
}: LaunchFlyingProductParams): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    onArrive?.();
    return false;
  }

  if (prefersReducedMotion()) {
    onArrive?.();
    return false;
  }

  const targetEl = findVisibleCartNavTarget();
  if (!originRect || !targetEl) {
    triggerCartIconBounce();
    onArrive?.();
    return false;
  }

  if (originRect.width <= 0 || originRect.height <= 0) {
    triggerCartIconBounce();
    onArrive?.();
    return false;
  }

  const targetRect = targetEl.getBoundingClientRect();
  if (targetRect.width <= 0 || targetRect.height <= 0) {
    triggerCartIconBounce();
    onArrive?.();
    return false;
  }

  const layer = ensureFlyLayer();
  if (!layer || activeFlights >= MAX_CONCURRENT_FLIGHTS) {
    triggerCartIconBounce();
    onArrive?.();
    return false;
  }

  const plan = computeCurvedFlightPlan(originRect, targetRect, {
    isRtl,
    viewportWidth: window.innerWidth || 390,
    viewportHeight: window.innerHeight || 844,
    durationMs: 700,
  });

  const node = document.createElement('div');
  node.setAttribute('data-flying-product-clone', 'true');
  node.style.position = 'fixed';
  node.style.left = `${Math.round(plan.startX - plan.sizePx / 2)}px`;
  node.style.top = `${Math.round(plan.startY - plan.sizePx / 2)}px`;
  node.style.width = `${plan.sizePx}px`;
  node.style.height = `${plan.sizePx}px`;
  node.style.borderRadius = '16px';
  node.style.overflow = 'hidden';
  node.style.display = 'flex';
  node.style.alignItems = 'center';
  node.style.justifyContent = 'center';
  node.style.padding = '4px';
  node.style.pointerEvents = 'none';
  node.style.willChange = 'transform, opacity';
  node.style.boxShadow = '0 10px 26px rgba(11, 34, 76, 0.28)';

  const safeSrc = imageUrl ? String(imageUrl) : '';
  if (isSafeImageSrc(safeSrc)) {
    node.style.background = '#FFFFFF';
    node.style.border = '2px solid rgba(232, 184, 56, 0.85)';
    const img = document.createElement('img');
    img.src = safeSrc;
    img.alt = '';
    img.decoding = 'async';
    img.style.width = '100%';
    img.style.height = '100%';
    img.style.objectFit = 'contain';
    img.style.display = 'block';
    img.onerror = () => {
      img.remove();
      node.style.background = '#0B224C';
      node.appendChild(buildPackageFallbackSvg());
    };
    node.appendChild(img);
  } else {
    node.style.background = '#0B224C';
    node.style.border = '2px solid rgba(232, 184, 56, 0.9)';
    node.appendChild(buildPackageFallbackSvg());
  }

  layer.appendChild(node);
  activeFlights += 1;

  let cleaned = false;
  const finish = () => {
    if (cleaned) return;
    cleaned = true;
    activeFlights = Math.max(0, activeFlights - 1);
    node.remove();
    triggerCartIconBounce();
    onArrive?.();
  };

  if (typeof node.animate === 'function') {
    const anim = node.animate(
      plan.keyframes.map((kf) => ({
        offset: kf.offset,
        transform: kf.transform,
        opacity: kf.opacity,
      })),
      {
        duration: plan.durationMs,
        easing: plan.easing,
        fill: 'forwards',
      }
    );
    anim.onfinish = finish;
    anim.oncancel = finish;
    window.setTimeout(finish, plan.durationMs + 140);
  } else {
    // Graceful fallback if Web Animations API is unavailable
    node.style.transition = `transform ${plan.durationMs}ms ${plan.easing}, opacity ${plan.durationMs}ms ease-out`;
    requestAnimationFrame(() => {
      const last = plan.keyframes[plan.keyframes.length - 1];
      node.style.transform = last.transform;
      node.style.opacity = '0';
    });
    window.setTimeout(finish, plan.durationMs + 60);
  }

  return true;
}
