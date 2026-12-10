DELETE FROM standing_orders_thresholds
WHERE order_quantity NOT IN (1, 2, 3);

UPDATE standing_orders_thresholds
SET checkout_threshold = CASE order_quantity
    WHEN 1 THEN 2
    WHEN 2 THEN 3
    WHEN 3 THEN 6
END
WHERE (order_quantity, checkout_threshold) IN (
    (1::NUMERIC, 4::NUMERIC),
    (2::NUMERIC, 7::NUMERIC),
    (3::NUMERIC, 10::NUMERIC)
);

INSERT INTO standing_orders_thresholds (checkout_threshold, order_quantity)
SELECT defaults.checkout_threshold, defaults.order_quantity
FROM (VALUES (2::NUMERIC, 1::NUMERIC), (3::NUMERIC, 2::NUMERIC), (6::NUMERIC, 3::NUMERIC))
    AS defaults(checkout_threshold, order_quantity)
WHERE NOT EXISTS (
    SELECT 1
    FROM standing_orders_thresholds existing
    WHERE existing.order_quantity = defaults.order_quantity
);

CREATE TABLE IF NOT EXISTS standing_orders_stage_two_thresholds (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    condition_key VARCHAR(64) NOT NULL UNIQUE,
    checkout_threshold NUMERIC NOT NULL
);

INSERT INTO standing_orders_stage_two_thresholds (condition_key, checkout_threshold)
VALUES
    ('five_copy_last_year_total', 700),
    ('five_copy_last_year_per_item', 8),
    ('four_copy_last_year_total', 300),
    ('four_copy_three_year_per_item', 7)
ON CONFLICT (condition_key) DO NOTHING;
