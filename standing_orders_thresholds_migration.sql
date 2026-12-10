CREATE TABLE IF NOT EXISTS standing_orders_thresholds (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    checkout_threshold NUMERIC NOT NULL,
    order_quantity NUMERIC NOT NULL
);

INSERT INTO standing_orders_thresholds (checkout_threshold, order_quantity)
SELECT defaults.checkout_threshold, defaults.order_quantity
FROM (VALUES (4::NUMERIC, 1::NUMERIC), (7::NUMERIC, 2::NUMERIC), (10::NUMERIC, 3::NUMERIC))
    AS defaults(checkout_threshold, order_quantity)
WHERE NOT EXISTS (SELECT 1 FROM standing_orders_thresholds);
