(function initializeStandingOrders(root, factory) {
  const standingOrders = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = standingOrders;
  } else {
    root.StandingOrders = standingOrders;
  }
}(typeof globalThis === 'object' ? globalThis : this, function createStandingOrders() {
  const DEFAULT_RECOMMENDATION_INPUTS = Object.freeze({
    averageCheckoutBasis: 'window',
    checkoutYears: 1,
    onlyItemsAddedWithinWindow: false,
    ignoreNewerTitles: false
  });

  function assignCopies(averageCheckouts, heldItems, rules, minimumHeldItems) {
    if (!Number.isFinite(averageCheckouts) || averageCheckouts <= 0) return 0;

    const recommendedCopies = rules.reduce(
      (copies, rule) => averageCheckouts >= rule.min
        ? Math.max(copies, rule.copies)
        : copies,
      0
    );
    if (recommendedCopies >= 4 &&
        (!Number.isSafeInteger(heldItems) || heldItems < minimumHeldItems)) {
      return rules.slice(0, 3).reduce(
        (copies, rule) => averageCheckouts >= rule.min
          ? Math.max(copies, rule.copies)
          : copies,
        0
      );
    }
    return recommendedCopies;
  }

  return Object.freeze({ DEFAULT_RECOMMENDATION_INPUTS, assignCopies });
}));
