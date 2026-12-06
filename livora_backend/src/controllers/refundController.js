const fs = require('fs');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const path = require('path');
const Refund = require('../models/Refund');
const Order = require('../models/Order');
const Policy = require('../models/Policy');
const Footer = require('../models/Footer');
const Customer = require('../models/Customer');
const Employee = require('../models/Employee');
const { logActivityInternal } = require('./activityLogController');
const { createNotification } = require('./notificationController');
const { sendSuccess, sendPaginated, sendError } = require('../utils/responseHelper');

/**
 * @desc    Get refund requests
 * @route   GET /api/refunds
 */
const getRefunds = async (req, res) => {
  try {
    const { search = '', status = 'all', page = 1, pageSize = 10 } = req.query;

    const filter = {};

    if (search && search.trim()) {
      // The admin table shows a derived code "REF-<orderCode>"; accept it as a search term too.
      const term = search.trim().replace(/^REF-/i, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { orderCode: { $regex: term, $options: 'i' } },
        { customerName: { $regex: term, $options: 'i' } },
        { customerPhone: { $regex: term, $options: 'i' } },
        { reason: { $regex: term, $options: 'i' } },
      ];
    }

    if (status !== 'all') {
      filter.status = status;
    }

    const pageNum = Math.max(1, parseInt(page));
    const limit = Math.max(1, Math.min(100, parseInt(pageSize)));

    const [totalItems, pendingCount, completedCount, totalRefundAmount] = await Promise.all([
      Refund.countDocuments(filter),
      Refund.countDocuments({ ...filter, status: 'pending' }),
      Refund.countDocuments({ ...filter, status: 'completed' }),
      Refund.aggregate([
        { $match: { ...filter, status: 'completed' } },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
    ]);

    const disbursedCapital = totalRefundAmount.length > 0 ? totalRefundAmount[0].total : 0;
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));
    const currentPage = Math.min(pageNum, totalPages);
    const skip = (currentPage - 1) * limit;

    const refunds = await Refund.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    const orderIds = refunds.map((r) => r.orderId).filter(Boolean);
    const linkedOrders = orderIds.length
      ? await Order.find({ _id: { $in: orderIds } }).select('_id totalAmount orderStatus paymentStatus').lean()
      : [];
    const orderById = new Map(linkedOrders.map((o) => [o._id.toString(), o]));

    const items = refunds.map((r) => ({
      id: r._id.toString(),
      orderId: r.orderId ? r.orderId.toString() : '',
      orderCode: r.orderCode || '',
      userId: r.userId ? r.userId.toString() : '',
      customerName: r.customerName || '',
      customerPhone: r.customerPhone || '',
      amount: r.amount || 0,
      orderTotalAmount: orderById.get(r.orderId?.toString())?.totalAmount ?? null,
      orderExists: orderById.has(r.orderId?.toString()),
      reason: r.reason || '',
      refundType: r.refundType || 'full',
      bankName: r.bankName || '',
      bankAccountNumber: r.bankAccountNumber || '',
      bankAccountOwner: r.bankAccountOwner || '',
      evidenceImages: r.evidenceImages || [],
      status: r.status,
      rejectReason: r.rejectReason || '',
      processedBy: r.processedBy || '',
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));

    // sendPaginated takes a single object: { items, page, pageSize, totalItems, totalPages, ...extra }.
    return sendPaginated(res, {
      items,
      page: currentPage,
      pageSize: limit,
      totalItems,
      totalPages,
      stats: {
        pending: pendingCount,
        completed: completedCount,
        totalRefundedAmount: disbursedCapital,
      },
    });
  } catch (error) {
    console.error('getRefunds error:', error);
    return sendError(res, 'Không thể tải danh sách hoàn tiền.', 500);
  }
};

const digitsOnly = (value) => String(value || '').replace(/\D/g, '');

/**
 * Work out who is submitting a refund request from the bearer token (if any).
 * - employee token  -> { role: 'admin' }
 * - customer token  -> { role: 'customer', customer }
 * - no / bad token  -> { role: 'guest' }
 * A token that is present but invalid or points at a missing account is rejected,
 * so a stale session never silently downgrades to guest.
 */
const resolveRefundActor = async (req) => {
  const token = /^Bearer\s+(.+)$/i.exec(req.get('authorization') || '')?.[1];
  if (!token) return { role: 'guest' };
  let claims;
  try {
    claims = jwt.verify(token, process.env.JWT_SECRET);
  } catch (_) {
    return { error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.', status: 401 };
  }
  if (!mongoose.isValidObjectId(claims.id)) {
    return { error: 'Phiên đăng nhập không hợp lệ.', status: 401 };
  }
  if (claims.role === 'customer') {
    const customer = await Customer.findById(claims.id).lean();
    if (!customer) return { error: 'Tài khoản không còn tồn tại.', status: 401 };
    return { role: 'customer', customer };
  }
  const employee = await Employee.findById(claims.id).lean();
  if (!employee) return { error: 'Tài khoản quản trị không còn tồn tại.', status: 403 };
  return { role: 'admin', employee };
};

/**
 * @desc    Create refund request
 * @route   POST /api/refunds
 * Ownership:
 * - Admin (employee token): may file for any order; phone is not required.
 * - Logged-in customer: the order must belong to their account (order.customerId).
 *   Orders placed without an account are accepted only when the phone matches the order.
 * - Guest (no token): order code + the phone on the order.
 */
const createRefund = async (req, res) => {
  try {
    const {
      orderCode,
      phone = '',
      reason,
      refundType = 'full',
      bankName = '',
      bankAccountNumber = '',
      bankAccountOwner = '',
      evidenceImages = [],
    } = req.body;

    const actor = await resolveRefundActor(req);
    if (actor.error) return sendError(res, actor.error, actor.status);

    if (!orderCode || !String(reason || '').trim()) {
      return sendError(res, 'Vui lòng cung cấp mã đơn hàng và lý do hoàn tiền.', 400);
    }

    const code = String(orderCode).trim();
    const order = await Order.findOne({ orderCode: { $in: [code, code.toUpperCase()] } });
    if (!order) {
      return sendError(res, 'Không tìm thấy đơn hàng với mã đã cung cấp.', 404);
    }

    // Order stores the buyer's contact under customerInfo (see models/Order.js).
    const orderPhone = digitsOnly(order.customerInfo?.phone);
    const phoneMatches = (candidate) => Boolean(orderPhone) && digitsOnly(candidate) === orderPhone;

    if (actor.role === 'customer') {
      const ownsOrder = order.customerId
        ? String(order.customerId) === String(actor.customer._id)
        : phoneMatches(phone) || phoneMatches(actor.customer.phone);
      if (!ownsOrder) {
        return sendError(res, 'Đơn hàng này không thuộc tài khoản của bạn.', 403);
      }
    } else if (actor.role === 'guest') {
      if (!phone) {
        return sendError(res, 'Vui lòng cung cấp số điện thoại đặt hàng.', 400);
      }
      if (!phoneMatches(phone)) {
        return sendError(res, 'Số điện thoại không khớp với thông tin đơn hàng.', 400);
      }
    }

    // Các trạng thái được phép yêu cầu hoàn tiền:
    // 1. delivered: Giao hàng thành công (đổi trả, lỗi sản phẩm)
    // 2. confirmed, processing, cancelled: khi đơn hàng ĐÃ THANH TOÁN (paymentStatus = paid)
    const isPaid = order.paymentStatus === 'paid';
    const isDelivered = order.orderStatus === 'delivered';
    const canRefund = order.paymentStatus !== 'refunded'
      && (isDelivered || (isPaid && ['confirmed', 'processing', 'cancelled'].includes(order.orderStatus)));

    if (!canRefund) {
      return sendError(
        res,
        order.paymentStatus === 'refunded'
          ? 'Đơn hàng này đã được hoàn tiền.'
          : `Đơn hàng ở trạng thái "${order.orderStatus}" (${isPaid ? 'Đã thanh toán' : 'Chưa thanh toán'}) không đủ điều kiện yêu cầu hoàn tiền. Hoàn tiền chỉ áp dụng cho đơn đã giao thành công hoặc đơn đã thanh toán bị hủy.`,
        400
      );
    }

    const existingPending = await Refund.findOne({
      orderId: order._id,
      status: 'pending',
    });
    if (existingPending) {
      return sendError(res, 'Đơn hàng này đang có một yêu cầu hoàn tiền chờ xử lý.', 400);
    }

    if (!['full', 'partial'].includes(refundType)) {
      return sendError(res, 'Loại hoàn tiền không hợp lệ.', 400);
    }
    const orderTotal = Number(order.totalAmount) || 0;
    const requestedAmount = Number(req.body.amount);
    const refundAmount = (!isNaN(requestedAmount) && requestedAmount > 0)
      ? Math.round(requestedAmount)
      : (refundType === 'full' ? orderTotal : Math.round(orderTotal * 0.5));
    if (refundAmount > orderTotal) {
      return sendError(res, 'Số tiền hoàn vượt quá giá trị đơn hàng.', 400);
    }

    const refund = new Refund({
      orderId: order._id,
      orderCode: order.orderCode,
      userId: order.customerId || null,
      customerName: order.customerInfo?.fullName || 'Khách hàng',
      customerPhone: order.customerInfo?.phone || String(phone).trim(),
      amount: refundAmount,
      reason: reason.trim(),
      refundType,
      bankName: String(bankName).trim(),
      bankAccountNumber: String(bankAccountNumber).trim(),
      bankAccountOwner: String(bankAccountOwner).trim(),
      evidenceImages: Array.isArray(evidenceImages) ? evidenceImages : [],
      status: 'pending',
    });

    await refund.save();

    createNotification({
      title: `Yêu cầu hoàn tiền mới: ${refund.orderCode}`,
      message: `Khách hàng ${refund.customerName} (${refund.customerPhone}) yêu cầu hoàn ${Number(refund.amount).toLocaleString('vi-VN')} đ cho đơn hàng #${refund.orderCode}. Lý do: ${refund.reason}`,
      type: 'refund',
      targetRoles: ['KE_TOAN', 'SUPER_ADMIN'],
      link: '/orders/refunds',
      entityId: refund._id,
      entityCode: refund.orderCode,
    }).catch(() => {});

    logActivityInternal({
      entityType: 'refund',
      entityId: refund._id.toString(),
      entityCode: refund.orderCode,
      action: actor.role === 'admin' ? 'Quản trị viên tạo yêu cầu hoàn tiền' : 'Khách hàng gửi yêu cầu hoàn tiền',
      performedBy: actor.role === 'admin' ? (actor.employee.fullName || actor.employee.email || 'Quản trị viên') : refund.customerName,
      role: actor.role === 'admin' ? 'admin' : 'customer',
      details: `Yêu cầu hoàn ${refund.amount.toLocaleString('vi-VN')} đ cho đơn ${refund.orderCode}. Lý do: ${refund.reason}`,
    });

    await Order.findByIdAndUpdate(order._id, {
      $push: {
        statusHistory: {
          status: order.orderStatus,
          timestamp: new Date(),
          note: `${actor.role === 'admin' ? 'Quản trị viên tạo' : 'Khách hàng gửi'} yêu cầu hoàn tiền: ${reason.trim()}`,
          actor: actor.role === 'admin' ? 'Admin' : 'Customer',
        },
      },
    });

    return sendSuccess(res, {
      id: refund._id.toString(),
      orderCode: refund.orderCode,
      amount: refund.amount,
      status: refund.status,
      createdAt: refund.createdAt,
    }, 'Gửi yêu cầu hoàn tiền thành công.', 201);
  } catch (error) {
    console.error('createRefund error:', error);
    return sendError(res, 'Không thể tạo yêu cầu hoàn tiền.', 500);
  }
};

/**
 * @desc    Process/Update refund status (Admin)
 * @route   PATCH /api/refunds/:id/status
 */
const updateRefundStatus = async (req, res) => {
  try {
    const { status, rejectReason, processedBy = 'Admin' } = req.body;

    if (!['completed', 'rejected'].includes(status)) {
      return sendError(res, 'Trạng thái hoàn tiền không hợp lệ.', 400);
    }

    if (!mongoose.isValidObjectId(req.params.id)) {
      return sendError(res, 'Không tìm thấy yêu cầu hoàn tiền.', 404);
    }
    const refund = await Refund.findById(req.params.id);
    if (!refund) return sendError(res, 'Không tìm thấy yêu cầu hoàn tiền.', 404);
    if (refund.status !== 'pending') {
      return sendError(res, 'Yêu cầu hoàn tiền này đã được xử lý trước đó.', 409);
    }

    if (status === 'rejected') {
      if (!rejectReason || !String(rejectReason).trim()) {
        return sendError(res, 'Vui lòng cung cấp lý do từ chối yêu cầu hoàn tiền.', 400);
      }
      refund.rejectReason = String(rejectReason).trim();
    } else {
      const order = await Order.findById(refund.orderId);
      if (!order) {
        return sendError(res, 'Đơn hàng liên kết không tồn tại trong hệ thống.', 404);
      }
      if (refund.amount > (Number(order.totalAmount) || 0)) {
        return sendError(res, 'Số tiền hoàn vượt quá giá trị đơn hàng.', 400);
      }
      order.paymentStatus = 'refunded';
      await order.save();
    }

    refund.status = status;
    refund.processedBy = processedBy;
    await refund.save();

    createNotification({
      title: `Yêu cầu hoàn tiền mới: ${refund.orderCode}`,
      message: `Khách hàng ${refund.customerName} (${refund.customerPhone}) yêu cầu hoàn ${Number(refund.amount).toLocaleString('vi-VN')} đ cho đơn hàng #${refund.orderCode}. Lý do: ${refund.reason}`,
      type: 'refund',
      targetRoles: ['KE_TOAN', 'SUPER_ADMIN'],
      link: '/orders/refunds',
      entityId: refund._id,
      entityCode: refund.orderCode,
    }).catch(() => {});

    logActivityInternal({
      entityType: 'refund',
      entityId: refund._id.toString(),
      entityCode: refund.orderCode,
      action: status === 'completed' ? 'Phê duyệt & Hoàn tiền' : 'Từ chối yêu cầu hoàn tiền',
      performedBy: processedBy || 'Quản trị viên (Admin)',
      role: 'admin',
      details: status === 'completed'
        ? `Đã hoàn trả số tiền ${refund.amount.toLocaleString('vi-VN')} đ cho đơn ${refund.orderCode}`
        : `Lý do từ chối: ${refund.rejectReason}`,
    });

    return sendSuccess(res, {
      id: refund._id.toString(),
      status: refund.status,
      rejectReason: refund.rejectReason,
      processedBy: refund.processedBy,
      updatedAt: refund.updatedAt,
    }, `Đã ${status === 'completed' ? 'chấp thuận' : 'từ chối'} hoàn tiền.`);
  } catch (error) {
    console.error('updateRefundStatus error:', error);
    return sendError(res, 'Không thể cập nhật trạng thái hoàn tiền.', 500);
  }
};

/**
 * @desc    Lấy file chính sách hoàn tiền đang lưu trong database
 * @route   GET /api/refunds/policy
 */
const getRefundPolicy = async (req, res) => {
  try {
    let policyDoc = await Policy.findOne().sort({ updatedAt: -1 });
    if (!policyDoc || !policyDoc.fileName) {
      // Thử tìm trong Footers
      const footerDoc = await Footer.findOne({ key: 'policy' });
      if (footerDoc && (footerDoc.fileName || footerDoc.value)) {
        return res.status(200).json({
          success: true,
          data: {
            fileName: footerDoc.fileName || footerDoc.value,
            fileSize: footerDoc.fileSize || '',
            fileUrl: footerDoc.fileUrl || (footerDoc.value && footerDoc.value.startsWith('/uploads') ? footerDoc.value : ''),
            fileData: footerDoc.fileData || '',
            updatedAt: footerDoc.updatedAt,
          },
        });
      }
      return res.status(200).json({
        success: true,
        data: null // Chưa có file nào tải lên, không để default
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        fileName: policyDoc.fileName,
        fileSize: policyDoc.fileSize,
        fileUrl: policyDoc.fileUrl,
        fileData: policyDoc.fileData,
        updatedAt: policyDoc.updatedAt
      }
    });
  } catch (error) {
    console.error('getRefundPolicy error:', error);
    return res.status(500).json({
      success: false,
      message: 'Lỗi khi lấy thông tin chính sách hoàn tiền: ' + error.message
    });
  }
};

/**
 * @desc    Tải lên / cập nhật file chính sách hoàn tiền vào database
 * @route   POST /api/refunds/policy
 */
const updateRefundPolicy = async (req, res) => {
  try {
    const { fileName, fileSize, fileData, updatedBy } = req.body;

    if (!fileName) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp tên file chính sách.'
      });
    }

    let savedFileUrl = '';
    let finalFileData = fileData || '';

    // Lưu file vào thư mục tĩnh public/uploads/policy
    if (fileData && fileData.startsWith('data:')) {
      try {
        const matches = fileData.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
        if (matches && matches.length === 3) {
          const buffer = Buffer.from(matches[2], 'base64');
          const cleanName = (fileName || 'chinh_sach_hoan_tien.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
          const targetDir = path.join(__dirname, '..', '..', 'public', 'uploads', 'policy');
          fs.mkdirSync(targetDir, { recursive: true });

          const diskFileName = `${Date.now()}_${cleanName}`;
          const filePath = path.join(targetDir, diskFileName);
          fs.writeFileSync(filePath, buffer);

          savedFileUrl = `/uploads/policy/${diskFileName}`;
        }
      } catch (fErr) {
        console.warn('Lỗi ghi file chính sách:', fErr.message);
      }
    }

    let policyDoc = await Policy.findOne();
    if (policyDoc) {
      policyDoc.fileName = fileName;
      policyDoc.fileSize = fileSize || '';
      policyDoc.fileUrl = savedFileUrl || policyDoc.fileUrl || '';
      policyDoc.fileData = finalFileData || policyDoc.fileData || '';
      policyDoc.updatedBy = updatedBy || 'Admin';
      await policyDoc.save();
    } else {
      policyDoc = await Policy.create({
        fileName,
        fileSize: fileSize || '',
        fileUrl: savedFileUrl || '',
        fileData: finalFileData || '',
        updatedBy: updatedBy || 'Admin'
      });
    }

    // Đồng thời đồng bộ vào Footer
    try {
      await Footer.findOneAndUpdate(
        { key: 'policy' },
        {
          key: 'policy',
          name: 'Chính sách mua hàng',
          subtitle: 'Tài liệu quy định chính sách mua hàng',
          value: savedFileUrl || fileName || '',
          fileName: policyDoc.fileName,
          fileUrl: policyDoc.fileUrl,
          fileSize: policyDoc.fileSize,
          fileData: policyDoc.fileData,
          status: 'Hiển thị',
          iconType: 'policy'
        },
        { upsert: true, new: true }
      );
    } catch (footerErr) {
      console.warn('Lỗi đồng bộ vào Footer:', footerErr.message);
    }

    return res.status(200).json({
      success: true,
      message: 'Cập nhật file chính sách mua hàng thành công.',
      data: {
        fileName: policyDoc.fileName,
        fileSize: policyDoc.fileSize,
        fileUrl: policyDoc.fileUrl,
        fileData: policyDoc.fileData,
        updatedAt: policyDoc.updatedAt
      }
    });
  } catch (error) {
    console.error('updateRefundPolicy error:', error);
    return res.status(500).json({
      success: false,
      message: 'Lỗi khi lưu file chính sách: ' + error.message
    });
  }
};

module.exports = {
  getRefunds,
  createRefund,
  updateRefundStatus,
  getRefundPolicy,
  updateRefundPolicy,
};
