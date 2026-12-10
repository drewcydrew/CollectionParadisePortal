const express = require('express');

const TABLE_NAME = 'standing_orders_thresholds';
const SETTINGS_TABLE_NAME = 'standing_orders_settings';
const STAGE_TWO_TABLE_NAME = 'standing_orders_stage_two_thresholds';
const STAGE_THREE_TABLE_NAME = 'standing_orders_stage_three_thresholds';
const MIN_THRESHOLD_COUNT = 3;
const MAX_THRESHOLD_COUNT = 8;
const STAGE_TWO_CONDITIONS = [
  'five_copy_last_year_total',
  'five_copy_last_year_per_item',
  'four_copy_last_year_total',
  'four_copy_three_year_per_item'
];
const STAGE_THREE_CONDITIONS = [
  'four_copy_window_per_item',
  'five_copy_window_per_item'
];

function parseNumericValue(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function validateThresholds(value) {
  if (!Array.isArray(value) || value.length < MIN_THRESHOLD_COUNT || value.length > MAX_THRESHOLD_COUNT) {
    return 'thresholds must contain between 3 and 8 tiers';
  }

  let previousThreshold = -Infinity;
  for (let index = 0; index < value.length; index += 1) {
    const tier = value[index];
    if (!tier || typeof tier !== 'object' || Array.isArray(tier) ||
        Object.keys(tier).some(key => !['checkout_threshold', 'order_quantity'].includes(key))) {
      return `tier ${index + 1} must contain only checkout_threshold and order_quantity`;
    }

    const checkoutThreshold = parseNumericValue(tier.checkout_threshold);
    const orderQuantity = parseNumericValue(tier.order_quantity);
    if (checkoutThreshold === null || checkoutThreshold < 0) {
      return `tier ${index + 1} checkout_threshold must be a non-negative number`;
    }
    if (!Number.isInteger(orderQuantity) || orderQuantity !== index + 1) {
      return `tier ${index + 1} order_quantity must be ${index + 1}`;
    }
    if (checkoutThreshold <= previousThreshold) {
      return 'checkout_threshold values must be strictly increasing';
    }
    previousThreshold = checkoutThreshold;
  }

  return null;
}

function validateStageTwoThresholds(value) {
  if (!Array.isArray(value) || value.length !== STAGE_TWO_CONDITIONS.length) {
    return 'stageTwoThresholds must contain all four Stage 2 conditions';
  }

  const conditions = new Set();
  for (const threshold of value) {
    if (!threshold || typeof threshold !== 'object' || Array.isArray(threshold) ||
        Object.keys(threshold).some(key => !['condition_key', 'checkout_threshold'].includes(key))) {
      return 'Each Stage 2 threshold must contain only condition_key and checkout_threshold';
    }

    if (!STAGE_TWO_CONDITIONS.includes(threshold.condition_key) || conditions.has(threshold.condition_key)) {
      return 'Stage 2 threshold condition keys must be unique and recognized';
    }
    const checkoutThreshold = parseNumericValue(threshold.checkout_threshold);
    if (checkoutThreshold === null || checkoutThreshold < 0) {
      return `${threshold.condition_key} must be a non-negative number`;
    }
    conditions.add(threshold.condition_key);
  }

  return conditions.size === STAGE_TWO_CONDITIONS.length
    ? null
    : 'stageTwoThresholds must contain all four Stage 2 conditions';
}

function validateStageThreeThresholds(value) {
  if (!Array.isArray(value) || value.length !== STAGE_THREE_CONDITIONS.length) {
    return 'stageThreeThresholds must contain both Step 3 conditions';
  }

  const conditions = new Set();
  const thresholds = new Map();
  for (const threshold of value) {
    if (!threshold || typeof threshold !== 'object' || Array.isArray(threshold) ||
        Object.keys(threshold).some(key => !['condition_key', 'checkout_threshold'].includes(key))) {
      return 'Each Step 3 threshold must contain only condition_key and checkout_threshold';
    }

    if (!STAGE_THREE_CONDITIONS.includes(threshold.condition_key) || conditions.has(threshold.condition_key)) {
      return 'Step 3 threshold condition keys must be unique and recognized';
    }
    const checkoutThreshold = parseNumericValue(threshold.checkout_threshold);
    if (checkoutThreshold === null || checkoutThreshold < 0) {
      return `${threshold.condition_key} must be a non-negative number`;
    }
    conditions.add(threshold.condition_key);
    thresholds.set(threshold.condition_key, checkoutThreshold);
  }

  if (conditions.size !== STAGE_THREE_CONDITIONS.length) {
    return 'stageThreeThresholds must contain both Step 3 conditions';
  }
  if (thresholds.get('four_copy_window_per_item') >= thresholds.get('five_copy_window_per_item')) {
    return 'four_copy_window_per_item must be less than five_copy_window_per_item';
  }
  return null;
}

module.exports = function createStandingOrdersThresholdsRouter(pool) {
  const router = express.Router();

  router.get('/', async (_req, res) => {
    try {
      const [result, stageTwoResult, stageThreeResult, settingsResult] = await Promise.all([
        pool.query(
        `SELECT id, checkout_threshold, order_quantity
         FROM ${TABLE_NAME}
         ORDER BY checkout_threshold ASC, order_quantity ASC, id ASC`
        ),
        pool.query(
          `SELECT id, condition_key, checkout_threshold
           FROM ${STAGE_TWO_TABLE_NAME}
           ORDER BY condition_key ASC`
        ),
        pool.query(
          `SELECT id, condition_key, checkout_threshold
           FROM ${STAGE_THREE_TABLE_NAME}
           ORDER BY condition_key ASC`
        ),
        pool.query(
          `SELECT setting_value
           FROM ${SETTINGS_TABLE_NAME}
           WHERE setting_key = 'minimum_held_items'`
        )
      ]);
      if (settingsResult.rows.length !== 1 ||
          !Number.isSafeInteger(Number(settingsResult.rows[0].setting_value)) ||
          Number(settingsResult.rows[0].setting_value) < 1) {
        throw new Error('Shared minimum held-items setting is missing or invalid');
      }
      return res.json({
        success: true,
        thresholds: result.rows,
        stageTwoThresholds: stageTwoResult.rows,
        stageThreeThresholds: stageThreeResult.rows,
        minimumHeldItems: Number(settingsResult.rows[0].setting_value)
      });
    } catch (error) {
      console.error('standing-orders-thresholds GET error:', error);
      return res.status(500).json({
        success: false,
        error: 'Failed to fetch standing-order thresholds',
        message: error.message
      });
    }
  });

  router.put('/', async (req, res) => {
    const thresholds = req.body?.thresholds;
    const stageTwoThresholds = req.body?.stageTwoThresholds;
    const stageThreeThresholds = req.body?.stageThreeThresholds;
    const minimumHeldItems = req.body?.minimumHeldItems;
    const parsedMinimumHeldItems = minimumHeldItems === undefined
      ? null
      : parseNumericValue(minimumHeldItems);
    const validationError = validateThresholds(thresholds);
    const stageTwoValidationError = stageTwoThresholds === undefined
      ? null
      : validateStageTwoThresholds(stageTwoThresholds);
    const stageThreeValidationError = stageThreeThresholds === undefined
      ? null
      : validateStageThreeThresholds(stageThreeThresholds);
    if (validationError || stageTwoValidationError || stageThreeValidationError ||
        (minimumHeldItems !== undefined &&
         (!Number.isSafeInteger(parsedMinimumHeldItems) || parsedMinimumHeldItems < 1))) {
      return res.status(400).json({
        success: false,
        error: validationError || stageTwoValidationError || stageThreeValidationError ||
          'minimumHeldItems must be a positive whole number'
      });
    }

    let client;
    let transactionStarted = false;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      transactionStarted = true;
      await client.query(`LOCK TABLE ${TABLE_NAME} IN SHARE ROW EXCLUSIVE MODE`);
      if (stageTwoThresholds !== undefined) {
        await client.query(`LOCK TABLE ${STAGE_TWO_TABLE_NAME} IN SHARE ROW EXCLUSIVE MODE`);
      }
      if (stageThreeThresholds !== undefined) {
        await client.query(`LOCK TABLE ${STAGE_THREE_TABLE_NAME} IN SHARE ROW EXCLUSIVE MODE`);
      }
      if (minimumHeldItems !== undefined) {
        await client.query(`LOCK TABLE ${SETTINGS_TABLE_NAME} IN SHARE ROW EXCLUSIVE MODE`);
      }
      await client.query(`DELETE FROM ${TABLE_NAME}`);

      const rows = [];
      for (const tier of thresholds) {
        const result = await client.query(
          `INSERT INTO ${TABLE_NAME} (checkout_threshold, order_quantity)
           VALUES ($1, $2)
           RETURNING id, checkout_threshold, order_quantity`,
          [parseNumericValue(tier.checkout_threshold), parseNumericValue(tier.order_quantity)]
        );
        rows.push(result.rows[0]);
      }

      if (stageTwoThresholds !== undefined) {
        await client.query(`DELETE FROM ${STAGE_TWO_TABLE_NAME}`);
        for (const threshold of stageTwoThresholds) {
          await client.query(
            `INSERT INTO ${STAGE_TWO_TABLE_NAME} (condition_key, checkout_threshold)
             VALUES ($1, $2)`,
            [threshold.condition_key, parseNumericValue(threshold.checkout_threshold)]
          );
        }
      }

      if (stageThreeThresholds !== undefined) {
        await client.query(`DELETE FROM ${STAGE_THREE_TABLE_NAME}`);
        for (const threshold of stageThreeThresholds) {
          await client.query(
            `INSERT INTO ${STAGE_THREE_TABLE_NAME} (condition_key, checkout_threshold)
             VALUES ($1, $2)`,
            [threshold.condition_key, parseNumericValue(threshold.checkout_threshold)]
          );
        }
      }

      if (minimumHeldItems !== undefined) {
        await client.query(
          `INSERT INTO ${SETTINGS_TABLE_NAME} (setting_key, setting_value)
           VALUES ('minimum_held_items', $1)
           ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
          [parsedMinimumHeldItems]
        );
      }

      await client.query('COMMIT');
      transactionStarted = false;
      return res.json({
        success: true,
        thresholds: rows,
        ...(stageTwoThresholds === undefined ? {} : { stageTwoThresholds }),
        ...(stageThreeThresholds === undefined ? {} : { stageThreeThresholds }),
        ...(minimumHeldItems === undefined ? {} : { minimumHeldItems: parsedMinimumHeldItems })
      });
    } catch (error) {
      if (transactionStarted) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          console.error('standing-orders-thresholds rollback error:', rollbackError);
        }
      }
      console.error('standing-orders-thresholds PUT error:', error);
      return res.status(500).json({
        success: false,
        error: 'Failed to replace standing-order thresholds',
        message: error.message
      });
    } finally {
      if (client) client.release();
    }
  });

  return router;
};
