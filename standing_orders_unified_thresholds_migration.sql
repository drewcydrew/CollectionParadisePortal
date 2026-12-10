DO $$
DECLARE
    third_copy_threshold NUMERIC;
    fourth_copy_threshold NUMERIC;
    fifth_copy_threshold NUMERIC;
    legacy_fourth_threshold NUMERIC;
    legacy_fifth_threshold NUMERIC;
BEGIN
    SELECT checkout_threshold
    INTO third_copy_threshold
    FROM standing_orders_thresholds
    WHERE order_quantity = 3
    ORDER BY id
    LIMIT 1;
    third_copy_threshold := COALESCE(third_copy_threshold, 6);

    IF to_regclass('standing_orders_stage_three_thresholds') IS NOT NULL THEN
        EXECUTE $query$
            SELECT
                MAX(checkout_threshold) FILTER (WHERE condition_key = 'four_copy_window_per_item'),
                MAX(checkout_threshold) FILTER (WHERE condition_key = 'five_copy_window_per_item')
            FROM standing_orders_stage_three_thresholds
        $query$
        INTO legacy_fourth_threshold, legacy_fifth_threshold;
    END IF;

    IF EXISTS (
        SELECT 1 FROM standing_orders_thresholds WHERE order_quantity = 4
    ) THEN
        SELECT checkout_threshold
        INTO fourth_copy_threshold
        FROM standing_orders_thresholds
        WHERE order_quantity = 4
        ORDER BY id
        LIMIT 1;
    ELSE
        fourth_copy_threshold := GREATEST(
            COALESCE(legacy_fourth_threshold, 7),
            third_copy_threshold + 0.1
        );
        INSERT INTO standing_orders_thresholds (checkout_threshold, order_quantity)
        VALUES (fourth_copy_threshold, 4);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM standing_orders_thresholds WHERE order_quantity = 5
    ) THEN
        fifth_copy_threshold := GREATEST(
            COALESCE(legacy_fifth_threshold, 8),
            fourth_copy_threshold + 0.1
        );
        INSERT INTO standing_orders_thresholds (checkout_threshold, order_quantity)
        VALUES (fifth_copy_threshold, 5);
    END IF;
END
$$;
