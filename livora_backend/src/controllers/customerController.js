const Customer = require('../models/Customer');
const Order = require('../models/Order');
const { logActivityInternal } = require('./activityLogController');
const { sendSuccess, sendPaginated, sendError } = require('../utils/responseHelper');

const getCleanCustomerCode = (c) => {
  if (c && c.code && typeof c.code === 'string' && c.code.trim()) {
    return c.code.trim().replace(/^#/, '');
  }
  return `KH-${c._id ? c._id.toString().slice(-4).toUpperCase() : '0001'}`;
};

const ORDER_STATUS_LABELS = {
  pending: 'Chờ xác nhận',
  confirmed: 'Đã xác nhận',
  processing: 'Đang xử lý',
  shipping: 'Đang giao',
  delivered: 'Đã giao',
  cancelled: 'Đã hủy',
};

// dd/mm/yyyy theo giờ Việt Nam, để admin hiển thị thẳng.
const formatDateVN = (d) =>
  d ? new Date(d).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric' }) : '';

/**
 * @desc    Get customers list with filter, search, summary & pagination
 * @route   GET /api/customers
 */
const getCustomers = async (req, res) => {
  try {
    const {
      search = '',
      customerType = 'all',
      status = 'all',
      page = 1,
      pageSize = 10,
      all = false,
    } = req.query;

    const filter = {};

    if (search && search.trim()) {
      const term = search.trim();
      filter.$or = [
        { code: { $regex: term, $options: 'i' } },
        { fullName: { $regex: term, $options: 'i' } },
        { phone: { $regex: term, $options: 'i' } },
        { email: { $regex: term, $options: 'i' } },
      ];
    }

    if (customerType !== 'all') {
      filter.customerType = customerType;
    }

    if (status !== 'all') {
      filter.status = status;
    }

    const isAll = all === 'true' || all === true;
    const pageNum = Math.max(1, parseInt(page));
    const limit = isAll ? 2000 : Math.max(1, Math.min(100, parseInt(pageSize)));

    const now = new Date();
    const firstDayOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [totalCustomers, registeredCustomers, guestCustomers, activeThisMonth, totalItems] = await Promise.all([
      Customer.countDocuments(),
      Customer.countDocuments({ customerType: 'registered' }),
      Customer.countDocuments({ customerType: 'guest' }),
      Customer.countDocuments({ lastActiveAt: { $gte: firstDayOfMonth } }),
      Customer.countDocuments(filter),
    ]);

    const totalPages = isAll ? 1 : Math.max(1, Math.ceil(totalItems / limit));
    const currentPage = isAll ? 1 : Math.min(pageNum, totalPages);
    const skip = isAll ? 0 : (currentPage - 1) * limit;

    const customers = await Customer.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    const items = customers.map((c) => {
      const defaultAddr = c.addresses?.find((a) => a.isDefault) || c.addresses?.[0];
      const addressString = defaultAddr
        ? [defaultAddr.addressLine, defaultAddr.ward, defaultAddr.district, defaultAddr.province].filter(Boolean).join(', ')
        : 'Chưa có địa chỉ';

      return {
        id: c._id.toString(),
        code: getCleanCustomerCode(c),
        fullName: c.fullName,
        email: c.email,
        phone: c.phone,
        customerType: c.customerType,
        status: c.status,
        isActive: c.status === 'active',
        activeThisMonth: c.lastActiveAt ? new Date(c.lastActiveAt) >= firstDayOfMonth : false,
        totalOrders: c.totalOrders || 0,
        accumulatedSpent: c.accumulatedSpent || 0,
        address: addressString,
        createdAt: c.createdAt,
      };
    });

    return sendPaginated(res, {
      items,
      page: currentPage,
      pageSize: limit,
      totalItems,
      totalPages,
      summary: {
        totalCustomers,
        registeredCustomers,
        guestCustomers,
        activeThisMonth,
      },
    });
  } catch (error) {
    console.error('getCustomers error:', error);
    return sendError(res, 'Không thể tải danh sách khách hàng.', 500);
  }
};

/**
 * @desc    Get customer details by ID (including address list & order history)
 * @route   GET /api/customers/:id
 */
const getCustomerById = async (req, res) => {
  try {
    const customer = await Customer.findById(req.params.id).lean();
    if (!customer) {
      return sendError(res, 'Không tìm thấy khách hàng.', 404);
    }

    // Lấy lịch sử đơn hàng của khách hàng: đơn lưu khách ở customerId;
    // số điện thoại là dự phòng cho đơn khách vãng lai chưa gắn customerId.
    const orderFilter = [{ customerId: customer._id }];
    if (customer.phone) orderFilter.push({ 'customerInfo.phone': customer.phone });
    const orders = await Order.find({ $or: orderFilter })
      .sort({ createdAt: -1 })
      .lean();

    const formattedOrders = orders.map((o) => {
      const statusLabel = ORDER_STATUS_LABELS[o.orderStatus] || o.orderStatus;
      return {
        orderId: o._id.toString(),
        orderCode: o.orderCode,
        orderDate: formatDateVN(o.createdAt),
        productDetails: (o.items || []).map((it) => `${it.productName} x${it.quantity}`).join(', '),
        totalAmount: o.totalAmount || 0,
        status: o.paymentStatus === 'refunded' ? `${statusLabel} · Đã hoàn tiền` : statusLabel,
        orderStatus: o.orderStatus,
        paymentStatus: o.paymentStatus,
        itemCount: o.items?.reduce((acc, it) => acc + it.quantity, 0) || 0,
      };
    });

    // Đơn đã hoàn tiền hoặc đã hủy không tính vào tổng giá trị.
    const totalOrderValue = orders
      .filter((o) => o.paymentStatus !== 'refunded' && o.orderStatus !== 'cancelled')
      .reduce((sum, o) => sum + (o.totalAmount || 0), 0);

    return sendSuccess(res, {
      id: customer._id.toString(),
      code: getCleanCustomerCode(customer),
      fullName: customer.fullName,
      email: customer.email,
      phone: customer.phone,
      customerType: customer.customerType,
      status: customer.status,
      isActive: customer.status === 'active',
      birthDate: customer.birthDate,
      gender: customer.gender,
      addresses: customer.addresses || [],
      totalOrders: orders.length,
      totalOrderValue,
      accumulatedSpent: totalOrderValue,
      orders: formattedOrders,
      createdAt: formatDateVN(customer.createdAt),
      registeredAt: customer.customerType === 'registered' ? formatDateVN(customer.createdAt) : '',
    });
  } catch (error) {
    console.error('getCustomerById error:', error);
    return sendError(res, 'Không thể tải thông tin chi tiết khách hàng.', 500);
  }
};

/**
 * @desc    Create new customer
 * @route   POST /api/customers
 */
const createCustomer = async (req, res) => {
  try {
    const { fullName, email, phone, customerType, address, birthDate, gender } = req.body;

    if (!fullName || !phone) {
      return sendError(res, 'Họ tên và số điện thoại là bắt buộc.', 400);
    }

    const count = await Customer.countDocuments();
    let codeNum = count + 1;
    let code = `KH-${String(codeNum).padStart(4, '0')}`;
    while (await Customer.findOne({ code })) {
      codeNum++;
      code = `KH-${String(codeNum).padStart(4, '0')}`;
    }

    const customer = new Customer({
      code,
      fullName: fullName.trim(),
      email: email ? email.trim().toLowerCase() : `${code.toLowerCase()}@guest.livora.vn`,
      phone: phone.trim(),
      customerType: customerType || 'registered',
      status: 'active',
      birthDate: birthDate || null,
      gender: gender || '',
      addresses: address ? [{
        isDefault: true,
        label: 'Mặc định',
        fullName: fullName.trim(),
        phone: phone.trim(),
        addressLine: address.trim(),
      }] : [],
    });

    await customer.save();

    logActivityInternal({
      entityType: 'customer',
      entityId: customer._id.toString(),
      entityCode: customer.code,
      action: 'Tạo hồ sơ khách hàng mới',
      performedBy: 'Quản trị viên (Admin)',
      role: 'admin',
      details: `Đăng ký hồ sơ cho khách hàng ${customer.fullName} - SĐT: ${customer.phone}`,
    });

    return sendSuccess(res, {
      id: customer._id.toString(),
      code: customer.code,
      fullName: customer.fullName,
      phone: customer.phone,
    }, 'Tạo thông tin khách hàng thành công.', 201);
  } catch (error) {
    console.error('createCustomer error:', error);
    return sendError(res, error.message || 'Không thể tạo khách hàng.', 500);
  }
};

/**
 * @desc    Update customer profile
 * @route   PUT /api/customers/:id
 */
const updateCustomer = async (req, res) => {
  try {
    const customer = await Customer.findById(req.params.id);
    if (!customer) return sendError(res, 'Không tìm thấy khách hàng.', 404);

    const { fullName, email, phone, birthDate, gender, status } = req.body;
    if (fullName) customer.fullName = fullName.trim();
    if (email) customer.email = email.trim().toLowerCase();
    if (phone) customer.phone = phone.trim();
    if (birthDate !== undefined) customer.birthDate = birthDate;
    if (gender !== undefined) customer.gender = gender;
    if (status) {
      customer.status = status;
      customer.isActive = status === 'active';
    }

    await customer.save();

    logActivityInternal({
      entityType: 'customer',
      entityId: customer._id.toString(),
      entityCode: customer.code,
      action: customer.status === 'active' ? 'Mở khóa tài khoản khách hàng' : 'Khóa tài khoản khách hàng',
      performedBy: 'Quản trị viên (Admin)',
      role: 'admin',
      details: `Thay đổi trạng thái tài khoản ${customer.fullName} sang: ${customer.status}`,
    });

    return sendSuccess(res, {
      id: customer._id.toString(),
      fullName: customer.fullName,
      email: customer.email,
      phone: customer.phone,
      status: customer.status,
    }, 'Cập nhật thông tin khách hàng thành công.');
  } catch (error) {
    console.error('updateCustomer error:', error);
    return sendError(res, error.message || 'Không thể cập nhật khách hàng.', 500);
  }
};

/**
 * @desc    Toggle customer active/locked status
 * @route   PATCH /api/customers/:id/toggle
 */
const toggleCustomer = async (req, res) => {
  try {
    const customer = await Customer.findById(req.params.id);
    if (!customer) return sendError(res, 'Không tìm thấy khách hàng.', 404);

    customer.status = customer.status === 'active' ? 'locked' : 'active';
    customer.isActive = customer.status === 'active';
    await customer.save();

    logActivityInternal({
      entityType: 'customer',
      entityId: customer._id.toString(),
      entityCode: customer.code,
      action: customer.status === 'active' ? 'Mở khóa tài khoản khách hàng' : 'Khóa tài khoản khách hàng',
      performedBy: 'Quản trị viên (Admin)',
      role: 'admin',
      details: `Thay đổi trạng thái tài khoản ${customer.fullName} sang: ${customer.status}`,
    });

    return sendSuccess(res, {
      id: customer._id.toString(),
      status: customer.status,
      isActive: customer.isActive,
    }, `Đã ${customer.status === 'active' ? 'mở khóa' : 'khóa'} tài khoản khách hàng.`);
  } catch (error) {
    console.error('toggleCustomer error:', error);
    return sendError(res, 'Không thể thay đổi trạng thái khách hàng.', 500);
  }
};

module.exports = {
  getCustomers,
  getCustomerById,
  createCustomer,
  updateCustomer,
  toggleCustomer,
};
