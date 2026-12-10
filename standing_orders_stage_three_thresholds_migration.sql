CREATE TABLE IF NOT EXISTS standing_orders_stage_three_thresholds (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    condition_key VARCHAR(64) NOT NULL UNIQUE,
    checkout_threshold NUMERIC NOT NULL
);

INSERT INTO standing_orders_stage_three_thresholds (condition_key, checkout_threshold)
VALUES
    ('four_copy_window_per_item', 7),
    ('five_copy_window_per_item', 8)
ON CONFLICT (condition_key) DO NOTHING;
