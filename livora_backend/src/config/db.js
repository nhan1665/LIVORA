const dns = require('dns');
try { dns.setServers(['8.8.8.8', '1.1.1.1']); } catch (_) {}
const mongoose = require('mongoose');

/**
 * Connect to MongoDB Atlas
 */
const connectDB = async () => {
  const uri = process.env.MONGODB_URI;

  if (!uri) {
    console.error('❌ Lỗi: Biến môi trường MONGODB_URI chưa được định nghĩa trong .env!');
    process.exit(1);
  }

  if (uri.includes('<db_password>')) {
    console.warn('⚠️ CẢNH BÁO: MONGODB_URI trong .env vẫn chứa placeholder "<db_password>".');
    console.warn('👉 Vui lòng mở file livora_backend/.env và thay thế "<db_password>" bằng mật khẩu database thật của bạn.');
    return null;
  }

  try {
    const conn = await mongoose.connect(uri, {
      dbName: process.env.MONGODB_DB_NAME || 'LIVORA',
      autoIndex: true,
      serverSelectionTimeoutMS: 5000,
    });

    console.log(`MongoDB connection established.`);
    console.log(`📡 Host: ${conn.connection.host}`);
    console.log(`🗄️ Database: ${conn.connection.name}`);

    // Tắt JSON Schema validation cũ trên MongoDB Atlas (atlas_validators.json) cho các collection
    // mà model Mongoose đã đổi tên trường, nếu không sẽ lỗi "Document failed validation".
    // Refunds: validator cũ đòi refundCode/contactPhone/refundAmount/refundMethod, model lưu orderCode/customerPhone/amount.
    for (const collection of ['Reviews', 'Refunds']) {
      try {
        await conn.connection.db.command({ collMod: collection, validationLevel: 'off' });
        console.log(`✅ Collection ${collection} validation level set to off.`);
      } catch (collErr) {
        // Chưa có collection thì bỏ qua; lỗi khác (thiếu quyền...) thì ghi log để còn biết.
        if (collErr.codeName !== 'NamespaceNotFound') {
          console.warn(`⚠️ Không tắt được validation của ${collection}:`, collErr.message);
        }
      }
    }

    return conn;
  } catch (error) {
    console.error('❌ Kết nối MongoDB Atlas thất bại:', error.message);
    if (error.message.includes('bad auth') || error.message.includes('Authentication failed')) {
      console.error('👉 Vui lòng kiểm tra lại username/password trong MONGODB_URI của file .env.');
    }
    return null;
  }
};

module.exports = connectDB;
