const Order = require('../models/Order');
const Customer = require('../models/Customer');
const Product = require('../models/Product');
const RoomDesign = require('../models/RoomDesign');
require('../models/Room'); // registered for populate('roomId')
const Review = require('../models/Review');
const Refund = require('../models/Refund');
const Contact = require('../models/Contact');
const { sendSuccess, sendError } = require('../utils/responseHelper');

// Doanh thu chỉ tính đơn đã giao thành công và chưa bị hoàn tiền.
const REVENUE_MATCH = { orderStatus: 'delivered', paymentStatus: { $ne: 'refunded' } };
const PERIODS = ['today', 'week', 'month', 'year'];

/** % thay đổi so với kỳ trước; null khi kỳ trước = 0 (không có cơ sở so sánh). */
const percentChange = (current, previous) => {
  if (!previous) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
};

/**
 * Khoảng thời gian của kỳ báo cáo + kỳ liền trước cùng độ dài, và cách chia cột biểu đồ.
 * Mốc thời gian dùng giờ của server (đơn hàng lưu createdAt UTC).
 */
const resolvePeriod = (period, year, now = new Date()) => {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  if (period === 'today') {
    const start = new Date(y, m, d);
    return { start, end: new Date(y, m, d + 1), prevStart: new Date(y, m, d - 1), bucket: 'hour', buckets: 24 };
  }
  if (period === 'week') {
    const start = new Date(y, m, d - 6);
    return { start, end: new Date(y, m, d + 1), prevStart: new Date(y, m, d - 13), bucket: 'day', buckets: 7 };
  }
  if (period === 'year') {
    const ty = Number(year) || y;
    return { start: new Date(ty, 0, 1), end: new Date(ty + 1, 0, 1), prevStart: new Date(ty - 1, 0, 1), bucket: 'month', buckets: 12 };
  }
  // month (mặc định): tháng hiện tại so với tháng trước
  return { start: new Date(y, m, 1), end: new Date(y, m + 1, 1), prevStart: new Date(y, m - 1, 1), bucket: 'day', buckets: new Date(y, m + 1, 0).getDate() };
};

const summarizeRevenue = async (start, end) => {
  const [agg] = await Order.aggregate([
    { $match: { ...REVENUE_MATCH, createdAt: { $gte: start, $lt: end } } },
    {
      $group: {
        _id: null,
        revenue: { $sum: '$totalAmount' },
        orders: { $sum: 1 },
        buyers: { $addToSet: { $ifNull: ['$customerId', '$customerInfo.phone'] } },
      },
    },
  ]);
  const revenue = agg?.revenue || 0;
  const orders = agg?.orders || 0;
  return {
    revenue,
    orders,
    buyers: agg ? agg.buyers.length : 0,
    averageOrderValue: orders > 0 ? Math.round(revenue / orders) : 0,
  };
};

/**
 * ==============================================================
 * DASHBOARD 1: BÁO CÁO DOANH THU & DÒNG TIỀN
 * @route GET /api/dashboard/revenue?period=today|week|month|year&year=2026
 * ==============================================================
 */
const getRevenueReport = async (req, res) => {
  try {
    const period = PERIODS.includes(req.query.period) ? req.query.period : 'month';
    const { start, end, prevStart, bucket, buckets } = resolvePeriod(period, req.query.year);

    const [current, previous, totalOrdersInPeriod, cancelledInPeriod, paymentMethodAgg, recentOrders, timeline] = await Promise.all([
      summarizeRevenue(start, end),
      summarizeRevenue(prevStart, start),
      Order.countDocuments({ createdAt: { $gte: start, $lt: end } }),
      Order.countDocuments({ orderStatus: 'cancelled', createdAt: { $gte: start, $lt: end } }),
      Order.aggregate([
        { $match: { ...REVENUE_MATCH, createdAt: { $gte: start, $lt: end } } },
        { $group: { _id: '$paymentMethod', total: { $sum: '$totalAmount' }, count: { $sum: 1 } } },
      ]),
      Order.find({ ...REVENUE_MATCH, createdAt: { $gte: start, $lt: end } })
        .sort({ createdAt: -1 })
        .limit(20)
        .lean(),
      Order.find({ ...REVENUE_MATCH, createdAt: { $gte: start, $lt: end } })
        .select('createdAt totalAmount')
        .lean(),
    ]);

    // Chia cột biểu đồ theo giờ / ngày / tháng của kỳ đã chọn
    const chart = Array.from({ length: buckets }, (_, i) => {
      let label;
      if (bucket === 'hour') label = `${String(i).padStart(2, '0')}h`;
      else if (bucket === 'month') label = `T${i + 1}`;
      else {
        const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
        label = `${String(day.getDate()).padStart(2, '0')}/${String(day.getMonth() + 1).padStart(2, '0')}`;
      }
      return { label, revenue: 0, orders: 0 };
    });
    timeline.forEach((o) => {
      const t = new Date(o.createdAt);
      let idx;
      if (bucket === 'hour') idx = t.getHours();
      else if (bucket === 'month') idx = t.getMonth();
      else idx = Math.floor((new Date(t.getFullYear(), t.getMonth(), t.getDate()) - start) / 86400000);
      if (chart[idx]) {
        chart[idx].revenue += Number(o.totalAmount) || 0;
        chart[idx].orders += 1;
      }
    });

    const paymentMethods = {
      cod: { count: 0, total: 0 },
      bank_transfer: { count: 0, total: 0 },
      online: { count: 0, total: 0 },
    };
    paymentMethodAgg.forEach((item) => {
      if (item._id && paymentMethods[item._id]) {
        paymentMethods[item._id] = { count: item.count, total: item.total };
      }
    });

    const recentTransactions = recentOrders.map((o) => ({
      id: o._id.toString(),
      orderCode: o.orderCode,
      customerName: o.customerInfo?.fullName || 'Khách hàng',
      paymentMethod: o.paymentMethod || 'cod',
      createdAt: o.createdAt,
      amount: o.totalAmount,
      status: o.orderStatus,
    }));

    return sendSuccess(res, {
      period,
      range: { start, end },
      summary: {
        totalRevenue: current.revenue,
        deliveredOrders: current.orders,
        totalOrders: totalOrdersInPeriod,
        cancelledOrders: cancelledInPeriod,
        averageOrderValue: current.averageOrderValue,
        buyingCustomers: current.buyers,
      },
      previous: {
        totalRevenue: previous.revenue,
        deliveredOrders: previous.orders,
        averageOrderValue: previous.averageOrderValue,
        buyingCustomers: previous.buyers,
      },
      change: {
        totalRevenue: percentChange(current.revenue, previous.revenue),
        deliveredOrders: percentChange(current.orders, previous.orders),
        averageOrderValue: percentChange(current.averageOrderValue, previous.averageOrderValue),
        buyingCustomers: percentChange(current.buyers, previous.buyers),
      },
      paymentMethods,
      chart,
      recentTransactions,
    });
  } catch (error) {
    console.error('getRevenueReport error:', error);
    return sendError(res, 'Không thể tải báo cáo doanh thu.', 500);
  }
};

/** Số lượng bán & doanh thu thực tế theo sản phẩm, lấy từ các đơn đã giao (chưa hoàn tiền). */
const salesByProduct = async () => {
  const rows = await Order.aggregate([
    { $match: REVENUE_MATCH },
    { $unwind: '$items' },
    { $group: { _id: '$items.productId', sold: { $sum: '$items.quantity' }, revenue: { $sum: '$items.subtotal' } } },
  ]);
  return new Map(rows.filter((r) => r._id).map((r) => [r._id.toString(), r]));
};

/**
 * ==============================================================
 * DASHBOARD 2: HIỆU SUẤT SẢN PHẨM & TỒN KHO
 * @route GET /api/dashboard/products
 * ==============================================================
 */
const getProductPerformanceReport = async (req, res) => {
  try {
    const [products, sales] = await Promise.all([
      Product.find({ isActive: true }).populate('categoryId', 'name slug').lean(),
      salesByProduct(),
    ]);

    const totalProducts = products.length;
    let totalInventoryValue = 0;
    let totalStockUnits = 0;
    let totalSoldUnits = 0;
    let lowStockCount = 0;
    let outOfStockCount = 0;
    let slowMovingCount = 0;

    const formattedProducts = products.map((p) => {
      const stock = Number(p.stockQuantity) || 0;
      const sale = sales.get(p._id.toString());
      const sold = sale ? Number(sale.sold) || 0 : 0;
      const price = Number(p.salePrice) > 0 ? Number(p.salePrice) : Number(p.price) || 0;

      totalInventoryValue += stock * price;
      totalStockUnits += stock;
      totalSoldUnits += sold;
      if (stock === 0) outOfStockCount++;
      else if (stock <= 5) lowStockCount++;
      if (sold === 0 && stock > 0) slowMovingCount++;

      return {
        id: p._id.toString(),
        sku: p.sku,
        name: p.name,
        slug: p.slug,
        categoryName: p.categoryId?.name || p.categorySlug || 'Khác',
        price,
        stock,
        sold,
        inventoryValue: stock * price,
        revenueGenerated: sale ? Number(sale.revenue) || 0 : 0,
        thumbnail: p.thumbnail || '',
      };
    });

    // Chỉ những sản phẩm thực sự đã bán mới vào danh sách bán chạy
    const topSelling = formattedProducts
      .filter((p) => p.sold > 0)
      .sort((a, b) => b.sold - a.sold || b.revenueGenerated - a.revenueGenerated)
      .slice(0, 6);

    const lowStockWarnings = formattedProducts
      .filter((p) => p.stock <= 5)
      .sort((a, b) => a.stock - b.stock)
      .slice(0, 8);

    const categoryMap = {};
    formattedProducts.forEach((p) => {
      const cat = p.categoryName || 'Khác';
      if (!categoryMap[cat]) categoryMap[cat] = { name: cat, productCount: 0, totalStock: 0, totalSold: 0, revenue: 0 };
      categoryMap[cat].productCount++;
      categoryMap[cat].totalStock += p.stock;
      categoryMap[cat].totalSold += p.sold;
      categoryMap[cat].revenue += p.revenueGenerated;
    });
    const categoryPerformance = Object.values(categoryMap)
      .sort((a, b) => b.revenue - a.revenue || b.productCount - a.productCount)
      .slice(0, 7);

    // Ma trận BCG theo doanh số thực (chỉ phân loại khi đã có đơn bán)
    const avgSold = totalProducts ? totalSoldUnits / totalProducts : 0;
    const avgPrice = totalProducts ? formattedProducts.reduce((sum, p) => sum + p.price, 0) / totalProducts : 0;
    const hasSales = totalSoldUnits > 0;
    const bcgMatrix = {
      stars: hasSales ? formattedProducts.filter((p) => p.sold > 0 && p.sold >= avgSold && p.price >= avgPrice).slice(0, 4) : [],
      cashCows: hasSales ? formattedProducts.filter((p) => p.sold > 0 && p.sold >= avgSold && p.price < avgPrice).slice(0, 4) : [],
      questionMarks: hasSales ? formattedProducts.filter((p) => p.sold > 0 && p.sold < avgSold).slice(0, 4) : [],
      dogs: formattedProducts.filter((p) => p.sold === 0 && p.stock > 0).slice(0, 4),
    };

    return sendSuccess(res, {
      summary: {
        totalProducts,
        totalInventoryValue,
        lowStockCount,
        outOfStockCount,
        slowMovingCount,
        totalSoldUnits,
        totalStockUnits,
        // Vòng quay tồn kho = số lượng đã bán / số lượng đang tồn (null khi chưa có tồn kho)
        inventoryTurnoverRate: totalStockUnits > 0 ? `${(totalSoldUnits / totalStockUnits).toFixed(2)}x` : null,
      },
      topSelling,
      lowStockWarnings,
      categoryPerformance,
      bcgMatrix,
    });
  } catch (error) {
    console.error('getProductPerformanceReport error:', error);
    return sendError(res, 'Không thể tải báo cáo hiệu suất sản phẩm.', 500);
  }
};

/**
 * ==============================================================
 * DASHBOARD 3: KHÔNG GIAN THIẾT KẾ & BÁN KÈM
 * @route GET /api/dashboard/spaces
 * Hệ thống chưa ghi nhận lượt xem không gian, nên báo cáo chỉ dùng dữ liệu có thật:
 * sản phẩm được gắn vào không gian và các đơn đã giao có chứa những sản phẩm đó.
 * ==============================================================
 */
const getSpacePerformanceReport = async (req, res) => {
  try {
    const [spaces, deliveredOrders] = await Promise.all([
      RoomDesign.find({ isActive: true }).populate('roomId', 'name').populate('suggestedProducts', 'name').lean(),
      Order.find(REVENUE_MATCH).select('items').lean(),
    ]);

    const totalSpaces = spaces.length;
    let totalHotspots = 0;
    const roomTypeCount = {};
    const productUsage = new Map();

    const spaceDetails = spaces.map((s) => {
      const products = (s.suggestedProducts || []).filter(Boolean);
      const productIds = new Set(products.map((p) => (p._id || p).toString()));
      totalHotspots += productIds.size;
      products.forEach((p) => {
        const key = (p._id || p).toString();
        const entry = productUsage.get(key) || { name: p.name || 'Sản phẩm', count: 0 };
        entry.count++;
        productUsage.set(key, entry);
      });

      const roomName = s.roomId?.name || 'Chưa gán phòng';
      roomTypeCount[roomName] = (roomTypeCount[roomName] || 0) + 1;

      // Đơn đã giao có chứa ít nhất 1 sản phẩm của không gian này
      let linkedOrders = 0;
      let linkedRevenue = 0;
      deliveredOrders.forEach((o) => {
        const matched = (o.items || []).filter((it) => it.productId && productIds.has(it.productId.toString()));
        if (matched.length) {
          linkedOrders++;
          linkedRevenue += matched.reduce((sum, it) => sum + (Number(it.subtotal) || 0), 0);
        }
      });

      return {
        id: s._id.toString(),
        name: s.name || 'Không gian',
        roomType: roomName,
        style: s.isTemplate ? 'Mẫu của LIVORA' : 'Khách hàng tự thiết kế',
        thumbnail: s.previewImage || '',
        hotspotsCount: productIds.size,
        linkedOrders,
        linkedRevenue,
      };
    });

    const topSpaces = [...spaceDetails]
      .sort((a, b) => b.linkedRevenue - a.linkedRevenue || b.hotspotsCount - a.hotspotsCount)
      .slice(0, 5);

    // Tỷ lệ đơn mua kèm: đơn đã giao có từ 2 sản phẩm khác nhau trở lên
    const multiItemOrders = deliveredOrders.filter((o) => Array.isArray(o.items) && o.items.length >= 2).length;
    const comboCrossSellRate = deliveredOrders.length > 0 ? Math.round((multiItemOrders / deliveredOrders.length) * 100) : 0;

    // Sản phẩm xuất hiện trong nhiều không gian nhất
    const stylePopularity = [...productUsage.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 5)
      .map((p) => ({ name: p.name, count: p.count, percentage: totalSpaces ? Math.round((p.count / totalSpaces) * 100) : 0 }));

    const roomDistribution = Object.keys(roomTypeCount).map((k) => ({
      room: k,
      count: roomTypeCount[k],
      share: totalSpaces ? Math.round((roomTypeCount[k] / totalSpaces) * 100) : 0,
    }));

    return sendSuccess(res, {
      summary: {
        totalSpaces,
        totalHotspots,
        avgHotspotsPerSpace: totalSpaces > 0 ? (totalHotspots / totalSpaces).toFixed(1) : '0',
        comboCrossSellRate: `${comboCrossSellRate}%`,
        customerDesigns: spaces.filter((s) => !s.isTemplate || s.customerId).length,
        deliveredOrders: deliveredOrders.length,
      },
      topSpaces,
      stylePopularity,
      roomDistribution,
    });
  } catch (error) {
    console.error('getSpacePerformanceReport error:', error);
    return sendError(res, 'Không thể tải báo cáo không gian.', 500);
  }
};

/**
 * ==============================================================
 * DASHBOARD 4: CHÂN DUNG KHÁCH HÀNG & GIÁ TRỊ VÒNG ĐỜI
 * @route GET /api/dashboard/customers
 * Mọi số liệu tính từ Orders (không tính đơn đã hủy), Reviews và Refunds thật.
 * ==============================================================
 */
const getCustomerAnalyticsReport = async (req, res) => {
  try {
    const INACTIVE_DAYS = 60;
    const [totalCustomers, perCustomer, orderCount, reviewAgg, refundCount, provinceAgg, contactAgg] = await Promise.all([
      Customer.countDocuments(),
      Order.aggregate([
        { $match: { orderStatus: { $ne: 'cancelled' }, customerId: { $ne: null } } },
        {
          $group: {
            _id: '$customerId',
            orders: { $sum: 1 },
            spent: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, '$totalAmount', 0] } },
            lastOrderAt: { $max: '$createdAt' },
          },
        },
      ]),
      Order.countDocuments({ orderStatus: { $ne: 'cancelled' } }),
      Review.aggregate([{ $group: { _id: null, avg: { $avg: '$rating' }, count: { $sum: 1 } } }]),
      Refund.countDocuments({ status: { $ne: 'rejected' } }),
      Order.aggregate([
        { $match: { orderStatus: { $ne: 'cancelled' } } },
        {
          $group: {
            _id: { $ifNull: ['$shippingProvince', { $ifNull: ['$customerInfo.province', ''] }] },
            ordersCount: { $sum: 1 },
            revenue: { $sum: '$totalAmount' },
          },
        },
        { $sort: { revenue: -1 } },
        { $limit: 5 },
      ]),
      Contact.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    ]);
    const contactsByStatus = Object.fromEntries(contactAgg.map((c) => [c._id, c.count]));
    const totalContacts = contactAgg.reduce((sum, c) => sum + c.count, 0);

    const inactiveBefore = new Date(Date.now() - INACTIVE_DAYS * 86400000);
    let vip = 0;
    let loyal = 0;
    let newBuyers = 0;
    let inactive = 0;
    let totalSpent = 0;
    let vipSpent = 0;
    perCustomer.forEach((c) => {
      totalSpent += c.spent;
      if (c.spent >= 15000000 || c.orders >= 3) {
        vip++;
        vipSpent += c.spent;
      }
      else if (c.orders >= 2) loyal++;
      else newBuyers++;
      if (c.lastOrderAt < inactiveBefore) inactive++;
    });
    const buyers = perCustomer.length;
    const pct = (n) => (totalCustomers > 0 ? Math.round((n / totalCustomers) * 100) : 0);

    const rfmSegments = [
      { segment: 'Khách hàng VIP (chi tiêu ≥ 15 triệu hoặc ≥ 3 đơn)', count: vip, percentage: pct(vip), action: 'Tặng voucher tri ân độc quyền & phục vụ 1-1', badgeClass: 'badge-vip' },
      { segment: 'Khách hàng thân thiết (2 đơn trở lên)', count: loyal, percentage: pct(loyal), action: 'Gợi ý sản phẩm phối hợp theo phòng đã mua', badgeClass: 'badge-loyal' },
      { segment: 'Khách hàng mới (1 đơn)', count: newBuyers, percentage: pct(newBuyers), action: 'Gửi mã giảm giá cho lần mua thứ 2', badgeClass: 'badge-new' },
      { segment: `Cần kích hoạt lại (không mua > ${INACTIVE_DAYS} ngày)`, count: inactive, percentage: pct(inactive), action: 'Gửi email / thông báo bộ sưu tập mới', badgeClass: 'badge-atrisk' },
    ];

    const geographicSales = provinceAgg.map((g) => ({
      province: g._id || 'Chưa rõ tỉnh/thành',
      ordersCount: g.ordersCount,
      revenue: g.revenue,
    }));

    const reviewStats = reviewAgg[0];
    return sendSuccess(res, {
      summary: {
        totalCustomers,
        buyingCustomers: buyers,
        vipCustomerCount: vip,
        vipRevenueShare: `${totalSpent > 0 ? Math.round((vipSpent / totalSpent) * 100) : 0}%`,
        openContacts: (contactsByStatus.new || 0) + (contactsByStatus.processing || 0),
        totalContacts,
        contactResolutionRate: totalContacts > 0 ? `${Math.round(((contactsByStatus.resolved || 0) / totalContacts) * 100)}%` : null,
        repeatCustomerRate: `${buyers > 0 ? Math.round(((vip + loyal) / buyers) * 100) : 0}%`,
        averageCustomerLtv: buyers > 0 ? Math.round(totalSpent / buyers) : 0,
        avgSatisfactionRating: reviewStats && reviewStats.count > 0 ? `${reviewStats.avg.toFixed(1)} / 5.0` : 'Chưa có đánh giá',
        totalReviews: reviewStats ? reviewStats.count : 0,
        refundRate: `${orderCount > 0 ? ((refundCount / orderCount) * 100).toFixed(1) : '0.0'}%`,
      },
      rfmSegments,
      geographicSales,
    });
  } catch (error) {
    console.error('getCustomerAnalyticsReport error:', error);
    return sendError(res, 'Không thể tải báo cáo chân dung khách hàng.', 500);
  }
};

module.exports = {
  getRevenueReport,
  getProductPerformanceReport,
  getSpacePerformanceReport,
  getCustomerAnalyticsReport,
};
