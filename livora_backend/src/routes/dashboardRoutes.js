const express = require('express');
const router = express.Router();
const requireAdmin = require('../middleware/requireAdmin');

// Business reports are internal: only signed-in staff may read them.
router.use(requireAdmin);
const {
  getRevenueReport,
  getProductPerformanceReport,
  getSpacePerformanceReport,
  getCustomerAnalyticsReport,
} = require('../controllers/dashboardController');

router.get('/revenue', getRevenueReport);
router.get('/products', getProductPerformanceReport);
router.get('/spaces', getSpacePerformanceReport);
router.get('/customers', getCustomerAnalyticsReport);

module.exports = router;
