"use strict";

function verifyProtectiveOrders(orders, {
  symbol,
  side,
  levels,
  quantities
}) {
  if (!Array.isArray(orders) || orders.length !== 4) return false;

  if (!symbol || !["BUY", "SELL"].includes(side)) return false;

  const expected = [
    {
      type: ["STOP_MARKET", "STOP"],
      price: levels?.stop,
      closePosition: true
    },
    {
      type: ["TAKE_PROFIT_MARKET", "TAKE_PROFIT"],
      price: levels?.tp1,
      quantity: quantities?.tp1
    },
    {
      type: ["TAKE_PROFIT_MARKET", "TAKE_PROFIT"],
      price: levels?.tp2,
      quantity: quantities?.tp2
    },
    {
      type: ["TAKE_PROFIT_MARKET", "TAKE_PROFIT"],
      price: levels?.tp3,
      quantity: quantities?.tp3
    }
  ];

  const used = new Set();

  for (const item of expected) {
    const matches = orders
      .map((order, index) => ({ order, index }))
      .filter(({ order, index }) => {
        if (used.has(index) || !order) return false;

        const orderType = order.orderType;
        const triggerPrice = Number(order.triggerPrice);

        const common =
          order.algoType === "CONDITIONAL" &&
          order.symbol === symbol &&
          order.side === side &&
          order.positionSide === "BOTH" &&
          order.workingType === "MARK_PRICE" &&
          item.type.includes(orderType) &&
          Number.isFinite(triggerPrice) &&
          Math.abs(triggerPrice - Number(item.price)) < 1e-10 &&
          order.algoStatus === "NEW";

        if (!common) return false;

        if (item.closePosition) {
          return String(order.closePosition) === "true";
        }

        return (
          String(order.reduceOnly) === "true" &&
          Math.abs(Number(order.quantity) - Number(item.quantity)) < 1e-10
        );
      });

    if (matches.length !== 1) return false;
    used.add(matches[0].index);
  }

  return used.size === 4;
}

module.exports = { verifyProtectiveOrders };
