CREATE TABLE IF NOT EXISTS standing_orders_settings (
    setting_key VARCHAR(64) PRIMARY KEY,
    setting_value INTEGER NOT NULL CHECK (setting_value > 0)
);

INSERT INTO standing_orders_settings (setting_key, setting_value)
VALUES ('minimum_held_items', 3)
ON CONFLICT (setting_key) DO NOTHING;
