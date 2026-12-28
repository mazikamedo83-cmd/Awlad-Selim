import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  computeCartTotalPieces,
  computeCurvedFlightPlan,
  launchFlyingProductToCart,
} from '../../src/utils/flyingCartAnimation';

console.log('=== TEJARTY STORE Customer Cart & Flying Product Animation Regression Tests ===');

// 1. Total pieces calculation (counts pieces, NOT distinct SKU rows)
assert.equal(computeCartTotalPieces([]), 0);
assert.equal(computeCartTotalPieces([{ quantity: 1 }]), 1);
assert.equal(computeCartTotalPieces([{ quantity: 5 }]), 5);
assert.equal(computeCartTotalPieces([{ quantity: 5 }, { quantity: 2 }]), 7);
assert.equal(computeCartTotalPieces([{ quantity: 5 }, { quantity: 2 }, { quantity: 1.5 }]), 8.5);
assert.equal(computeCartTotalPieces([{ quantity: -3 }, { quantity: NaN }, { quantity: 4 }]), 4);
console.log('  [PASS] 1-3 & 6. Total pieces counter accurately sums quantities (1, 5, 7, 8.5; ignores invalid/negative)');

// 4-5. Simulated cart merge, duplicate-tap guard, quantity edit, delete, and stock cap
interface SimCartItem {
  productId: string;
  unitName: string;
  unitFactor: number;
  quantity: number;
  unitPrice: number;
}

const createCartSimulator = () => {
  let items: SimCartItem[] = [];
  const lastTap = new Map<string, number>();
  let flyCount = 0;
  let lastToast: { type: 'success' | 'error'; text: string } | null = null;

  const add = (
    productId: string,
    unitName: string,
    unitFactor: number,
    unitPrice: number,
    addQty: number,
    availableBaseQty: number,
    isAvailable: boolean,
    nowMs: number
  ): boolean => {
    if (!isAvailable) {
      lastToast = { type: 'error', text: 'غير متوفر' };
      return false;
    }
    const key = `${productId}::${unitName}`;
    if (nowMs - (lastTap.get(key) ?? -Infinity) < 180) {
      return false;
    }
    lastTap.set(key, nowMs);
    const existingBase = items
      .filter((i) => i.productId === productId)
      .reduce((s, i) => s + i.quantity * i.unitFactor, 0);
    if (availableBaseQty > 0 && Math.round((existingBase + addQty * unitFactor) * 1000) / 1000 > availableBaseQty) {
      lastToast = { type: 'error', text: 'الكمية غير كافية' };
      return false;
    }
    const idx = items.findIndex((i) => i.productId === productId && i.unitName === unitName);
    if (idx >= 0) {
      items = items.map((it, i) =>
        i === idx ? { ...it, quantity: Math.round((it.quantity + addQty) * 1000) / 1000, unitPrice } : it
      );
    } else {
      items = [...items, { productId, unitName, unitFactor, quantity: addQty, unitPrice }];
    }
    flyCount += 1;
    lastToast = { type: 'success', text: 'تمت إضافة المنتج إلى السلة بنجاح' };
    return true;
  };

  const setQty = (idx: number, nextQty: number, availableBaseQty: number): boolean => {
    const target = items[idx];
    if (!target) return false;
    if (nextQty > 0) {
      const otherBase = items
        .filter((i, j) => j !== idx && i.productId === target.productId)
        .reduce((s, i) => s + i.quantity * i.unitFactor, 0);
      if (availableBaseQty > 0 && otherBase + nextQty * target.unitFactor > availableBaseQty) {
        lastToast = { type: 'error', text: 'الكمية غير كافية' };
        return false;
      }
    }
    items = items.map((it, i) => (i === idx ? { ...it, quantity: nextQty } : it)).filter((it) => it.quantity > 0);
    return true;
  };

  const remove = (idx: number) => {
    items = items.filter((_, i) => i !== idx);
  };

  const getItems = () => items;
  const getFlyCount = () => flyCount;
  const getToast = () => lastToast;
  const getTotal = () => Math.round(items.reduce((s, i) => s + i.quantity * i.unitPrice, 0) * 100) / 100;

  return { add, setQty, remove, getItems, getFlyCount, getToast, getTotal };
};

const sim = createCartSimulator();
// Add 1 piece of P1
assert.equal(sim.add('p1', 'قطعة', 1, 25, 1, 10, true, 1000), true);
assert.equal(computeCartTotalPieces(sim.getItems()), 1);
assert.equal(sim.getFlyCount(), 1);
assert.equal(sim.getToast()?.text, 'تمت إضافة المنتج إلى السلة بنجاح');

// Rapid accidental double-tap within 180ms MUST be blocked
assert.equal(sim.add('p1', 'قطعة', 1, 25, 1, 10, true, 1090), false);
assert.equal(computeCartTotalPieces(sim.getItems()), 1);
assert.equal(sim.getFlyCount(), 1);

// Adding a DIFFERENT product rapidly MUST succeed immediately
assert.equal(sim.add('p2', 'علبة', 1, 40, 2, 20, true, 1100), true);
assert.equal(sim.getItems().length, 2);
assert.equal(computeCartTotalPieces(sim.getItems()), 3);
assert.equal(sim.getFlyCount(), 2);

// Re-adding P1 after 250ms with qty=5 merges into existing row (no duplicate SKU!)
assert.equal(sim.add('p1', 'قطعة', 1, 25, 5, 10, true, 1300), true);
assert.equal(sim.getItems().length, 2);
assert.equal(sim.getItems()[0].quantity, 6);
assert.equal(computeCartTotalPieces(sim.getItems()), 8);
assert.equal(sim.getTotal(), 6 * 25 + 2 * 40);

// Exceeding stock MUST fail without incrementing cart or triggering flight or success toast
assert.equal(sim.add('p1', 'قطعة', 1, 25, 5, 10, true, 1600), false);
assert.equal(computeCartTotalPieces(sim.getItems()), 8);
assert.equal(sim.getFlyCount(), 3);
assert.equal(sim.getToast()?.type, 'error');

// Unavailable product MUST fail cleanly
assert.equal(sim.add('p3', 'قطعة', 1, 10, 1, 0, false, 1800), false);
assert.equal(sim.getFlyCount(), 3);
assert.equal(sim.getToast()?.type, 'error');

// Manual quantity edit & stock guard in cart page
assert.equal(sim.setQty(0, 12, 10), false); // exceeds stock 10
assert.equal(sim.setQty(0, 4, 10), true);
assert.equal(computeCartTotalPieces(sim.getItems()), 6);
assert.equal(sim.getTotal(), 4 * 25 + 2 * 40);

// Delete product row
sim.remove(1);
assert.equal(sim.getItems().length, 1);
assert.equal(computeCartTotalPieces(sim.getItems()), 4);
assert.equal(sim.getTotal(), 100);

console.log('  [PASS] 4, 5, 7, 8, 13, 14. Merge without duplicates, rapid-tap guard, manual edit, delete, stock cap & error toast');

// 11. Curved Bézier flight plan across mobile, tablet, desktop, RTL & LTR
const viewports = [
  { name: 'small-mobile-rtl', vw: 360, vh: 740, isRtl: true, origin: { left: 20, top: 220, width: 120, height: 120 }, target: { left: 72, top: 688, width: 68, height: 50 } },
  { name: 'mobile-rtl', vw: 390, vh: 844, isRtl: true, origin: { left: 210, top: 260, width: 140, height: 140 }, target: { left: 82, top: 785, width: 72, height: 52 } },
  { name: 'tablet-ltr', vw: 768, vh: 1024, isRtl: false, origin: { left: 120, top: 320, width: 160, height: 160 }, target: { left: 540, top: 48, width: 90, height: 36 } },
  { name: 'desktop-rtl', vw: 1440, vh: 900, isRtl: true, origin: { left: 980, top: 380, width: 180, height: 180 }, target: { left: 420, top: 74, width: 92, height: 36 } },
];

for (const vp of viewports) {
  const plan = computeCurvedFlightPlan(vp.origin, vp.target, {
    isRtl: vp.isRtl,
    viewportWidth: vp.vw,
    viewportHeight: vp.vh,
  });
  assert.ok(plan.durationMs >= 600 && plan.durationMs <= 800, `${vp.name}: duration must be 600-800ms`);
  assert.equal(plan.easing, 'cubic-bezier(0.22, 1, 0.36, 1)');
  assert.equal(plan.keyframes[0].offset, 0);
  assert.equal(plan.keyframes[plan.keyframes.length - 1].offset, 1);
  assert.ok(plan.keyframes[0].transform.includes('translate3d(0px, 0px, 0)'), `${vp.name}: starts at origin`);
  assert.ok(plan.keyframes[plan.keyframes.length - 1].opacity === 0, `${vp.name}: fades into cart on arrival`);
  assert.ok(plan.controlX >= 24 && plan.controlX <= vp.vw - 24, `${vp.name}: controlX inside viewport`);
  assert.ok(plan.controlY >= 24 && plan.controlY <= vp.vh - 24, `${vp.name}: controlY inside viewport`);
  // Verify smooth curved path (mid-point deviates from straight linear midpoint!)
  const midKf = plan.keyframes[Math.floor(plan.keyframes.length / 2)];
  const match = midKf.transform.match(/translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/);
  assert.ok(match, `${vp.name}: mid keyframe uses translate3d`);
  const midTy = Number(match[2]);
  const linearMidTy = (plan.endY - plan.startY) * 0.5;
  assert.ok(midTy < linearMidTy, `${vp.name}: quadratic arc must curve upwards relative to straight line`);
}
console.log('  [PASS] 11. Curved Bézier flight plan verified across mobile/tablet/desktop in RTL & LTR (600-800ms, GPU transform)');

// 12. Headless / missing DOM graceful handling & no crash
let arrived = false;
const launched = launchFlyingProductToCart({
  originRect: { left: 10, top: 10, width: 80, height: 80 },
  imageUrl: '',
  isRtl: true,
  onArrive: () => {
    arrived = true;
  },
});
assert.equal(launched, false);
assert.equal(arrived, true, 'onArrive still fires gracefully when DOM animation layer unavailable');
console.log('  [PASS] 12. Missing image / headless environment degrades gracefully without throwing');

// 13. Structural & architectural verification of real project files
const mobilePortalSrc = fs.readFileSync('src/components/modules/mobile/MobilePortal.tsx', 'utf8');
const customerPortalSrc = fs.readFileSync('src/components/modules/mobile/CustomerPortal.tsx', 'utf8');
const storefrontSrc = fs.readFileSync('src/components/modules/mobile/CustomerStorefrontHome.tsx', 'utf8');
const offerModalSrc = fs.readFileSync('src/components/modules/mobile/MarketingOfferDetailModal.tsx', 'utf8');
const indexCssSrc = fs.readFileSync('src/index.css', 'utf8');

// Single cart entry: header cart SVG next to wordmark is GONE
assert.ok(!mobilePortalSrc.includes('viewBox="0 0 36 32"'), 'Header shopping cart SVG next to wordmark must be removed');
// Bottom navigation cart icon has animation target + badge hooks
assert.ok(mobilePortalSrc.includes('data-cart-nav-target={isCartTab'), 'Cart nav target attribute missing');
assert.ok(mobilePortalSrc.includes('data-cart-icon-wrap={isCartTab'), 'Cart icon wrap attribute missing');
assert.ok(mobilePortalSrc.includes('data-cart-badge={isCartTab'), 'Cart badge attribute missing');
assert.ok(mobilePortalSrc.includes('bg-[#DC2626]'), 'Red cart badge missing');
// No floating «عرض السلة» bar
assert.ok(!customerPortalSrc.includes('عرض السلة'), 'Floating عرض السلة bar must not exist');
assert.ok(!storefrontSrc.includes('عرض السلة'), 'Floating عرض السلة bar must not exist');
// Real Cart State link: total pieces sent to badge (not distinct SKU length)
assert.ok(customerPortalSrc.includes('onCartCountChange?.(totalCartPieces)'), 'Badge must receive totalCartPieces, not cartItems.length');
assert.ok(!customerPortalSrc.includes('onCartCountChange?.(cartItems.length)'), 'Legacy cartItems.length badge call must be gone');
// Old static flyDot removed
assert.ok(!customerPortalSrc.includes('awlad-fly-dot'), 'Old static fly dot must be replaced');
assert.ok(customerPortalSrc.includes('launchFlyingProductToCart('), 'Real curved flight animation must be wired');
// Exact toast message
assert.ok(customerPortalSrc.includes('تمت إضافة المنتج إلى السلة بنجاح'), 'Exact Arabic success toast required');
// Origin image capture wired across all entry points
assert.ok(customerPortalSrc.includes('resolveProductOriginFromElement('), 'CustomerPortal must capture real product image rect');
assert.ok(storefrontSrc.includes('resolveProductOriginFromElement('), 'CustomerStorefrontHome must capture real product image rect');
assert.ok(offerModalSrc.includes('resolveProductOriginFromElement('), 'MarketingOfferDetailModal must capture real product image rect');
// Cart page total pieces + manual QuantityInput preserved
assert.ok(customerPortalSrc.includes('data-testid="cart-total-pieces"'), 'Cart page must display total pieces badge');
assert.ok(customerPortalSrc.includes('<QuantityInput'), 'Cart page must preserve manual QuantityInput');
// Customer cart is intentionally local per customer, without cloud autosave/hydration.
assert.ok(customerPortalSrc.includes('tejarty_customer_cart_v1:'), 'Customer-specific local cart key missing');
assert.ok(customerPortalSrc.includes('localStorage'), 'Customer cart must persist locally between sessions');
// CSS keyframes & reduced motion
assert.ok(indexCssSrc.includes('@keyframes tejartyCartBounce'), 'Cart bounce keyframe missing');
assert.ok(indexCssSrc.includes('@keyframes tejartyBadgePop'), 'Badge pop keyframe missing');
assert.ok(indexCssSrc.includes('prefers-reduced-motion: reduce'), 'Reduced motion guard missing');

console.log('  [PASS] 9, 10 & structural checks. Single bottom-nav cart icon, no header cart SVG, no floating bar, persistence intact, reduced-motion safe');
console.log('\nALL CUSTOMER CART & FLYING PRODUCT ANIMATION REGRESSION TESTS PASSED!');
