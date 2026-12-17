import cleanoxPool from '../../shared/db/cleanox.js';
import { normalizeCoretPrice } from '../../shared/utils/posServicePrice.js';
import { paymentMethodGroupFieldSql } from '../../shared/utils/posCollaborationPayment.js';
import { searchComplaints } from '../../shared/utils/posComplaints.js';

const DURATION_UNITS = new Set(['jam', 'hari', 'minggu', 'bulan']);
const STATUS_VALUES = new Set(['Aktif', 'Nonaktif']);
const PROMO_TYPES = new Set(['persen', 'nominal']);

function toMoney(value) {
  return Number(Number(value || 0).toFixed(2));
}

function normalizeStatus(value, fallback = 'Aktif') {
  const status = String(value || fallback).trim();
  return STATUS_VALUES.has(status) ? status : fallback;
}

export const listCategories = async (_req, res) => {
  try {
    const [rows] = await cleanoxPool.query(
      `SELECT id, name FROM mst_category ORDER BY name ASC`
    );
    return res.json({ categories: rows });
  } catch (error) {
    console.error('[pos-master/listCategories]', error.message);
    return res.status(500).json({ message: 'Gagal mengambil kategori' });
  }
};

export const listSatuans = async (_req, res) => {
  try {
    const [rows] = await cleanoxPool.query(
      `SELECT id, satuan_name FROM mst_satuan WHERE is_active = 1 ORDER BY satuan_name ASC`
    );
    return res.json({ satuans: rows });
  } catch (error) {
    console.error('[pos-master/listSatuans]', error.message);
    return res.status(500).json({ message: 'Gagal mengambil satuan' });
  }
};

export const listServices = async (req, res) => {
  const search = String(req.query.search || '').trim();
  const status = String(req.query.status || '').trim();
  const categoryId = req.query.category_id ? Number(req.query.category_id) : null;

  try {
    let sql = `
      SELECT
        s.id,
        s.name,
        s.category_id,
        c.name AS category_name,
        s.satuan_id,
        s.satuan_name,
        s.duration_value,
        s.duration_unit,
        s.takehome_days,
        s.status,
        sp.price,
        sp.coret_price,
        sp.updated_at AS price_updated_at,
        s.created_at,
        s.updated_at
      FROM mst_services s
      LEFT JOIN mst_category c ON c.id = s.category_id
      LEFT JOIN mst_service_prices sp ON sp.service_id = s.id
      WHERE 1 = 1`;
    const params = [];

    if (search) {
      sql += ` AND s.name LIKE ?`;
      params.push(`%${search}%`);
    }
    if (status && STATUS_VALUES.has(status)) {
      sql += ` AND COALESCE(s.status, 'Aktif') = ?`;
      params.push(status);
    }
    if (categoryId) {
      sql += ` AND s.category_id = ?`;
      params.push(categoryId);
    }

    sql += ` ORDER BY s.name ASC`;

    const [rows] = await cleanoxPool.query(sql, params);
    return res.json({
      services: rows.map((row) => ({
        ...row,
        price: row.price == null ? null : Number(row.price),
        coret_price: row.coret_price == null ? null : Number(row.coret_price),
      })),
    });
  } catch (error) {
    console.error('[pos-master/listServices]', error.message);
    return res.status(500).json({ message: 'Gagal mengambil daftar service' });
  }
};

async function upsertServicePrice(connection, serviceId, price, coretPrice) {
  const money = toMoney(price);
  const coret =
    coretPrice == null ? null : toMoney(coretPrice);
  await connection.query(
    `INSERT INTO mst_service_prices (service_id, price, coret_price, created_at, updated_at)
     VALUES (?, ?, ?, CURRENT_TIMESTAMP(0), CURRENT_TIMESTAMP(0))
     ON DUPLICATE KEY UPDATE
       price = VALUES(price),
       coret_price = VALUES(coret_price),
       updated_at = CURRENT_TIMESTAMP(0)`,
    [serviceId, money, coret]
  );
  return money;
}

async function resolveSatuan(connection, satuanIdRaw) {
  if (satuanIdRaw === '' || satuanIdRaw == null) {
    return { satuan_id: null, satuan_name: null };
  }

  const satuanId = Number(satuanIdRaw);
  if (!Number.isFinite(satuanId) || satuanId <= 0) {
    return { error: 'Satuan tidak valid' };
  }

  const [[row]] = await connection.query(
    `SELECT id, satuan_name FROM mst_satuan WHERE id = ? AND is_active = 1 LIMIT 1`,
    [satuanId]
  );
  if (!row) {
    return { error: 'Satuan tidak valid' };
  }

  return {
    satuan_id: Number(row.id),
    satuan_name: row.satuan_name,
  };
}

function parseServiceBody(body, { includeSatuan = true } = {}) {
  const name = String(body?.name || '').trim();
  const price = Number(body?.price);
  const category_id =
    body?.category_id === '' || body?.category_id == null ? null : Number(body.category_id);
  const duration_value =
    body?.duration_value === '' || body?.duration_value == null
      ? null
      : Number(body.duration_value);
  const duration_unit_raw = String(body?.duration_unit || '').trim();
  const duration_unit = duration_unit_raw
    ? DURATION_UNITS.has(duration_unit_raw)
      ? duration_unit_raw
      : null
    : null;
  const takehome_days =
    body?.takehome_days === '' || body?.takehome_days == null
      ? null
      : Number(body.takehome_days);
  const status = normalizeStatus(body?.status);
  const coretParsed = normalizeCoretPrice(body?.coret_price);

  let satuan_id;
  if (includeSatuan) {
    if (!Object.prototype.hasOwnProperty.call(body, 'satuan_id')) {
      satuan_id = undefined;
    } else if (body.satuan_id === '' || body.satuan_id == null) {
      satuan_id = null;
    } else {
      satuan_id = Number(body.satuan_id);
      if (!Number.isFinite(satuan_id) || satuan_id <= 0) {
        return { error: 'Satuan tidak valid' };
      }
    }
  }

  if (!name) return { error: 'Nama service wajib diisi' };
  if (!Number.isFinite(price) || price < 0) return { error: 'Harga tidak valid' };
  if (coretParsed.error) return { error: coretParsed.error };
  if (duration_value != null && (!Number.isFinite(duration_value) || duration_value < 0)) {
    return { error: 'Durasi tidak valid' };
  }
  if (duration_unit_raw && !duration_unit) {
    return { error: 'Satuan durasi tidak valid' };
  }
  if (takehome_days != null && (!Number.isFinite(takehome_days) || takehome_days < 0)) {
    return { error: 'Estimasi hari Take Home tidak valid' };
  }
  if (category_id != null && !Number.isFinite(category_id)) {
    return { error: 'Kategori tidak valid' };
  }

  return {
    data: {
      name,
      price,
      coret_price: coretParsed.value,
      category_id,
      satuan_id,
      duration_value,
      duration_unit,
      takehome_days,
      status,
    },
  };
}

export const createService = async (req, res) => {
  const parsed = parseServiceBody(req.body);
  if (parsed.error) return res.status(400).json({ message: parsed.error });

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();

    if (parsed.data.category_id) {
      const [[cat]] = await connection.query(`SELECT id FROM mst_category WHERE id = ? LIMIT 1`, [
        parsed.data.category_id,
      ]);
      if (!cat) {
        await connection.rollback();
        return res.status(400).json({ message: 'Kategori tidak ditemukan' });
      }
    }

    const satuanResolved = await resolveSatuan(connection, parsed.data.satuan_id);
    if (satuanResolved.error) {
      await connection.rollback();
      return res.status(400).json({ message: satuanResolved.error });
    }

    const [result] = await connection.query(
      `INSERT INTO mst_services
        (name, price, satuan_id, satuan_name, category_id, duration_value, duration_unit, takehome_days, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(0), CURRENT_TIMESTAMP(0))`,
      [
        parsed.data.name,
        toMoney(parsed.data.price),
        satuanResolved.satuan_id,
        satuanResolved.satuan_name,
        parsed.data.category_id,
        parsed.data.duration_value,
        parsed.data.duration_unit,
        parsed.data.takehome_days,
        parsed.data.status,
      ]
    );

    const serviceId = result.insertId;
    await upsertServicePrice(
      connection,
      serviceId,
      parsed.data.price,
      parsed.data.coret_price
    );
    await connection.commit();

    return res.status(201).json({ message: 'Service berhasil dibuat', id: serviceId });
  } catch (error) {
    await connection.rollback();
    console.error('[pos-master/createService]', error.message);
    return res.status(500).json({ message: 'Gagal membuat service' });
  } finally {
    connection.release();
  }
};

export const updateService = async (req, res) => {
  const serviceId = Number(req.params.id);
  if (!serviceId) return res.status(400).json({ message: 'ID service tidak valid' });

  const parsed = parseServiceBody(req.body, { includeSatuan: true });
  if (parsed.error) return res.status(400).json({ message: parsed.error });

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();

    const [[existing]] = await connection.query(
      `SELECT id, satuan_id, satuan_name FROM mst_services WHERE id = ? LIMIT 1`,
      [serviceId]
    );
    if (!existing) {
      await connection.rollback();
      return res.status(404).json({ message: 'Service tidak ditemukan' });
    }

    if (parsed.data.category_id) {
      const [[cat]] = await connection.query(`SELECT id FROM mst_category WHERE id = ? LIMIT 1`, [
        parsed.data.category_id,
      ]);
      if (!cat) {
        await connection.rollback();
        return res.status(400).json({ message: 'Kategori tidak ditemukan' });
      }
    }

    let satuan_id = existing.satuan_id;
    let satuan_name = existing.satuan_name;
    if (parsed.data.satuan_id !== undefined) {
      const satuanResolved = await resolveSatuan(connection, parsed.data.satuan_id);
      if (satuanResolved.error) {
        await connection.rollback();
        return res.status(400).json({ message: satuanResolved.error });
      }
      satuan_id = satuanResolved.satuan_id;
      satuan_name = satuanResolved.satuan_name;
    }

    await connection.query(
      `UPDATE mst_services
       SET name = ?,
           price = ?,
           satuan_id = ?,
           satuan_name = ?,
           category_id = ?,
           duration_value = ?,
           duration_unit = ?,
           takehome_days = ?,
           status = ?,
           updated_at = CURRENT_TIMESTAMP(0)
       WHERE id = ?`,
      [
        parsed.data.name,
        toMoney(parsed.data.price),
        satuan_id,
        satuan_name,
        parsed.data.category_id,
        parsed.data.duration_value,
        parsed.data.duration_unit,
        parsed.data.takehome_days,
        parsed.data.status,
        serviceId,
      ]
    );

    await upsertServicePrice(
      connection,
      serviceId,
      parsed.data.price,
      parsed.data.coret_price
    );
    await connection.commit();

    return res.json({ message: 'Service berhasil diperbarui' });
  } catch (error) {
    await connection.rollback();
    console.error('[pos-master/updateService]', error.message);
    return res.status(500).json({ message: 'Gagal memperbarui service' });
  } finally {
    connection.release();
  }
};

export const deleteService = async (req, res) => {
  const serviceId = Number(req.params.id);
  if (!serviceId) return res.status(400).json({ message: 'ID service tidak valid' });

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query(`DELETE FROM mst_service_promos WHERE service_id = ?`, [serviceId]);
    await connection.query(`DELETE FROM mst_service_prices WHERE service_id = ?`, [serviceId]);
    const [result] = await connection.query(`DELETE FROM mst_services WHERE id = ?`, [serviceId]);
    if (!result.affectedRows) {
      await connection.rollback();
      return res.status(404).json({ message: 'Service tidak ditemukan' });
    }
    await connection.commit();

    return res.json({ message: 'Service berhasil dihapus' });
  } catch (error) {
    await connection.rollback();
    // Foreign key riwayat (nota, agenda, bundle) menolak penghapusan.
    if (error.code === 'ER_ROW_IS_REFERENCED_2') {
      return res.status(409).json({
        message:
          'Service sudah dipakai di transaksi, agenda, atau bundle sehingga tidak bisa dihapus. Ubah statusnya menjadi Nonaktif.',
      });
    }
    console.error('[pos-master/deleteService]', error.message);
    return res.status(500).json({ message: 'Gagal menghapus service' });
  } finally {
    connection.release();
  }
};

export const listPromos = async (req, res) => {
  const search = String(req.query.search || '').trim();
  const status = String(req.query.status || '').trim();

  try {
    let sql = `
      SELECT
        p.id,
        p.name,
        p.promo_type,
        p.promo_value,
        p.description,
        p.status,
        p.created_at,
        p.updated_at,
        COUNT(sp.id) AS service_count
      FROM mst_promos p
      LEFT JOIN mst_service_promos sp ON sp.promo_id = p.id
      WHERE 1 = 1`;
    const params = [];

    if (search) {
      sql += ` AND p.name LIKE ?`;
      params.push(`%${search}%`);
    }
    if (status && STATUS_VALUES.has(status)) {
      sql += ` AND COALESCE(p.status, 'Aktif') = ?`;
      params.push(status);
    }

    sql += `
      GROUP BY
        p.id, p.name, p.promo_type, p.promo_value, p.description,
        p.status, p.created_at, p.updated_at
      ORDER BY p.name ASC`;

    const [rows] = await cleanoxPool.query(sql, params);
    return res.json({
      promos: rows.map((row) => ({
        ...row,
        promo_value: Number(row.promo_value || 0),
        service_count: Number(row.service_count || 0),
      })),
    });
  } catch (error) {
    console.error('[pos-master/listPromos]', error.message);
    return res.status(500).json({ message: 'Gagal mengambil daftar promo' });
  }
};

export const getPromoDetail = async (req, res) => {
  const promoId = Number(req.params.id);
  if (!promoId) return res.status(400).json({ message: 'ID promo tidak valid' });

  try {
    const [[promo]] = await cleanoxPool.query(
      `SELECT id, name, promo_type, promo_value, description, status, created_at, updated_at
       FROM mst_promos WHERE id = ? LIMIT 1`,
      [promoId]
    );
    if (!promo) return res.status(404).json({ message: 'Promo tidak ditemukan' });

    const [links] = await cleanoxPool.query(
      `SELECT service_id FROM mst_service_promos WHERE promo_id = ?`,
      [promoId]
    );

    return res.json({
      promo: {
        ...promo,
        promo_value: Number(promo.promo_value || 0),
        service_ids: links.map((row) => Number(row.service_id)),
      },
    });
  } catch (error) {
    console.error('[pos-master/getPromoDetail]', error.message);
    return res.status(500).json({ message: 'Gagal mengambil detail promo' });
  }
};

function parsePromoBody(body) {
  const name = String(body?.name || '').trim();
  const promo_type = String(body?.promo_type || '').trim();
  const promo_value = Number(body?.promo_value);
  const description = String(body?.description || '').trim() || null;
  const status = normalizeStatus(body?.status);
  const service_ids = Array.isArray(body?.service_ids)
    ? [...new Set(body.service_ids.map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0))]
    : [];

  if (!name) return { error: 'Nama promo wajib diisi' };
  if (!PROMO_TYPES.has(promo_type)) return { error: 'Tipe promo tidak valid' };
  if (!Number.isFinite(promo_value) || promo_value <= 0) {
    return { error: 'Nilai promo harus lebih dari 0' };
  }
  if (promo_type === 'persen' && promo_value > 100) {
    return { error: 'Promo persen maksimal 100' };
  }

  return {
    data: {
      name,
      promo_type,
      promo_value: toMoney(promo_value),
      description,
      status,
      service_ids,
    },
  };
}

async function replacePromoServices(connection, promoId, serviceIds) {
  if (serviceIds.length > 0) {
    const [existing] = await connection.query(
      `SELECT id FROM mst_services WHERE id IN (${serviceIds.map(() => '?').join(',')})`,
      serviceIds
    );
    if (existing.length !== serviceIds.length) {
      throw new Error('SERVICE_IDS_INVALID');
    }
  }

  await connection.query(`DELETE FROM mst_service_promos WHERE promo_id = ?`, [promoId]);

  for (const serviceId of serviceIds) {
    await connection.query(
      `INSERT INTO mst_service_promos (service_id, promo_id, created_at, updated_at)
       VALUES (?, ?, CURRENT_TIMESTAMP(0), CURRENT_TIMESTAMP(0))`,
      [serviceId, promoId]
    );
  }
}

export const createPromo = async (req, res) => {
  const parsed = parsePromoBody(req.body);
  if (parsed.error) return res.status(400).json({ message: parsed.error });

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();

    const [result] = await connection.query(
      `INSERT INTO mst_promos
        (name, promo_type, promo_value, description, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP(0), CURRENT_TIMESTAMP(0))`,
      [
        parsed.data.name,
        parsed.data.promo_type,
        parsed.data.promo_value,
        parsed.data.description,
        parsed.data.status,
      ]
    );

    const promoId = result.insertId;
    await replacePromoServices(connection, promoId, parsed.data.service_ids);
    await connection.commit();

    return res.status(201).json({ message: 'Promo berhasil dibuat', id: promoId });
  } catch (error) {
    await connection.rollback();
    if (error.message === 'SERVICE_IDS_INVALID') {
      return res.status(400).json({ message: 'Ada service_id yang tidak valid' });
    }
    console.error('[pos-master/createPromo]', error.message);
    return res.status(500).json({ message: 'Gagal membuat promo' });
  } finally {
    connection.release();
  }
};

export const updatePromo = async (req, res) => {
  const promoId = Number(req.params.id);
  if (!promoId) return res.status(400).json({ message: 'ID promo tidak valid' });

  const parsed = parsePromoBody(req.body);
  if (parsed.error) return res.status(400).json({ message: parsed.error });

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();

    const [[existing]] = await connection.query(
      `SELECT id FROM mst_promos WHERE id = ? LIMIT 1`,
      [promoId]
    );
    if (!existing) {
      await connection.rollback();
      return res.status(404).json({ message: 'Promo tidak ditemukan' });
    }

    await connection.query(
      `UPDATE mst_promos
       SET name = ?,
           promo_type = ?,
           promo_value = ?,
           description = ?,
           status = ?,
           updated_at = CURRENT_TIMESTAMP(0)
       WHERE id = ?`,
      [
        parsed.data.name,
        parsed.data.promo_type,
        parsed.data.promo_value,
        parsed.data.description,
        parsed.data.status,
        promoId,
      ]
    );

    await replacePromoServices(connection, promoId, parsed.data.service_ids);
    await connection.commit();

    return res.json({ message: 'Promo berhasil diperbarui' });
  } catch (error) {
    await connection.rollback();
    if (error.message === 'SERVICE_IDS_INVALID') {
      return res.status(400).json({ message: 'Ada service_id yang tidak valid' });
    }
    console.error('[pos-master/updatePromo]', error.message);
    return res.status(500).json({ message: 'Gagal memperbarui promo' });
  } finally {
    connection.release();
  }
};

export const listPaymentMethods = async (req, res) => {
  const isActiveRaw = req.query.is_active;
  try {
    let sql = `
      SELECT
        id,
        \`group\` AS method_group,
        sub_group,
        code,
        name,
        label,
        is_active,
        requires_member_balance
      FROM mst_payment_method
      WHERE 1 = 1`;
    const params = [];

    if (isActiveRaw !== undefined && isActiveRaw !== '') {
      sql += ` AND is_active = ?`;
      params.push(Number(isActiveRaw) ? 1 : 0);
    }

    sql += ` ORDER BY ${paymentMethodGroupFieldSql('`group`')}, id ASC`;

    const [rows] = await cleanoxPool.query(sql, params);
    return res.json({
      data: rows.map((row) => ({
        ...row,
        is_active: Boolean(Number(row.is_active)),
      })),
    });
  } catch (error) {
    console.error('[pos-master/listPaymentMethods]', error.message);
    return res.status(500).json({ message: 'Gagal mengambil metode pembayaran' });
  }
};

export const listComplaints = async (req, res) => {
  try {
    return res.json({ data: await searchComplaints(req.query.search) });
  } catch (error) {
    console.error('[pos-master/listComplaints]', error.message);
    return res.status(502).json({ message: 'Data komplain tidak dapat diakses' });
  }
};

const DISCOUNT_TYPES = new Set(['persen', 'nominal', 'additional']);

function parseDiscountBody(body) {
  const name = String(body?.name || '').trim();
  const discount_type = String(body?.discount_type || '').trim();
  const description = String(body?.description || '').trim() || null;
  const status = normalizeStatus(body?.status);

  if (!name) return { error: 'Nama diskon wajib diisi' };
  if (!DISCOUNT_TYPES.has(discount_type)) return { error: 'Tipe diskon tidak valid' };

  if (discount_type === 'additional') {
    return {
      data: {
        name,
        discount_type,
        discount_value: 0,
        description,
        status,
      },
    };
  }

  const discount_value = Number(body?.discount_value);
  if (!Number.isFinite(discount_value) || discount_value <= 0) {
    return { error: 'Nilai diskon harus lebih dari 0' };
  }
  if (discount_type === 'persen' && discount_value > 100) {
    return { error: 'Diskon persen maksimal 100' };
  }

  return {
    data: {
      name,
      discount_type,
      discount_value: toMoney(discount_value),
      description,
      status,
    },
  };
}

export const listDiscounts = async (req, res) => {
  const search = String(req.query.search || '').trim();
  const status = String(req.query.status || '').trim();

  try {
    let sql = `
      SELECT
        id,
        name,
        discount_type,
        discount_value,
        description,
        status,
        created_at,
        updated_at
      FROM mst_discounts
      WHERE 1 = 1`;
    const params = [];

    if (search) {
      sql += ` AND name LIKE ?`;
      params.push(`%${search}%`);
    }
    if (status && STATUS_VALUES.has(status)) {
      sql += ` AND COALESCE(status, 'Aktif') = ?`;
      params.push(status);
    }

    sql += ` ORDER BY name ASC`;

    const [rows] = await cleanoxPool.query(sql, params);
    return res.json({
      discounts: rows.map((row) => ({
        ...row,
        discount_value: Number(row.discount_value || 0),
      })),
    });
  } catch (error) {
    console.error('[pos-master/listDiscounts]', error.message);
    return res.status(500).json({ message: 'Gagal mengambil daftar diskon' });
  }
};

export const getDiscountDetail = async (req, res) => {
  const discountId = Number(req.params.id);
  if (!discountId) return res.status(400).json({ message: 'ID diskon tidak valid' });

  try {
    const [[discount]] = await cleanoxPool.query(
      `SELECT id, name, discount_type, discount_value, description, status, created_at, updated_at
       FROM mst_discounts WHERE id = ? LIMIT 1`,
      [discountId]
    );
    if (!discount) return res.status(404).json({ message: 'Diskon tidak ditemukan' });

    return res.json({
      discount: {
        ...discount,
        discount_value: Number(discount.discount_value || 0),
      },
    });
  } catch (error) {
    console.error('[pos-master/getDiscountDetail]', error.message);
    return res.status(500).json({ message: 'Gagal mengambil detail diskon' });
  }
};

export const createDiscount = async (req, res) => {
  const parsed = parseDiscountBody(req.body);
  if (parsed.error) return res.status(400).json({ message: parsed.error });

  try {
    const [result] = await cleanoxPool.query(
      `INSERT INTO mst_discounts
        (name, discount_type, discount_value, description, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP(0), CURRENT_TIMESTAMP(0))`,
      [
        parsed.data.name,
        parsed.data.discount_type,
        parsed.data.discount_value,
        parsed.data.description,
        parsed.data.status,
      ]
    );
    return res.status(201).json({ message: 'Diskon berhasil dibuat', id: result.insertId });
  } catch (error) {
    console.error('[pos-master/createDiscount]', error.message);
    return res.status(500).json({ message: 'Gagal membuat diskon' });
  }
};

export const updateDiscount = async (req, res) => {
  const discountId = Number(req.params.id);
  if (!discountId) return res.status(400).json({ message: 'ID diskon tidak valid' });

  const parsed = parseDiscountBody(req.body);
  if (parsed.error) return res.status(400).json({ message: parsed.error });

  try {
    const [[existing]] = await cleanoxPool.query(
      `SELECT id FROM mst_discounts WHERE id = ? LIMIT 1`,
      [discountId]
    );
    if (!existing) return res.status(404).json({ message: 'Diskon tidak ditemukan' });

    await cleanoxPool.query(
      `UPDATE mst_discounts
       SET name = ?,
           discount_type = ?,
           discount_value = ?,
           description = ?,
           status = ?,
           updated_at = CURRENT_TIMESTAMP(0)
       WHERE id = ?`,
      [
        parsed.data.name,
        parsed.data.discount_type,
        parsed.data.discount_value,
        parsed.data.description,
        parsed.data.status,
        discountId,
      ]
    );

    return res.json({ message: 'Diskon berhasil diperbarui' });
  } catch (error) {
    console.error('[pos-master/updateDiscount]', error.message);
    return res.status(500).json({ message: 'Gagal memperbarui diskon' });
  }
};

export const getCareReportTips = async (req, res) => {
  const includeAll = req.query.all === 'true';
  try {
    let sql = `
      SELECT
        id,
        category_key,
        category_id,
        label,
        item_sub_label,
        item_prefix,
        title,
        keywords,
        tips,
        sort_order,
        is_active,
        created_at,
        updated_at
       FROM mst_care_report_tips
    `;
    if (!includeAll) {
      sql += ` WHERE is_active = 1`;
    }
    sql += ` ORDER BY sort_order ASC, id ASC`;
    const [rows] = await cleanoxPool.query(sql);

    const data = rows.map((row) => ({
      ...row,
      keywords: typeof row.keywords === 'string' ? JSON.parse(row.keywords) : (row.keywords || []),
      tips: typeof row.tips === 'string' ? JSON.parse(row.tips) : (row.tips || []),
    }));

    return res.json({ success: true, tips: data });
  } catch (error) {
    console.error('[pos-master/getCareReportTips]', error.message);
    return res.status(500).json({ success: false, message: 'Gagal mengambil tips perawatan care report' });
  }
};

export const createCareReportTip = async (req, res) => {
  const { category_key, category_id, label, item_sub_label, item_prefix, title, keywords, tips, sort_order, is_active } = req.body;
  if (!category_key || !label || !title || !Array.isArray(tips)) {
    return res.status(400).json({ message: 'Kolom category_key, label, title, dan tips wajib diisi' });
  }
  try {
    const key = String(category_key).trim().toLowerCase().replace(/\s+/g, '_');
    const [[existing]] = await cleanoxPool.query(`SELECT id FROM mst_care_report_tips WHERE category_key = ? LIMIT 1`, [key]);
    if (existing) {
      return res.status(400).json({ message: `Kategori key "${key}" sudah digunakan` });
    }
    const [result] = await cleanoxPool.query(
      `INSERT INTO mst_care_report_tips
       (category_key, category_id, label, item_sub_label, item_prefix, title, keywords, tips, sort_order, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        key,
        category_id ? Number(category_id) : null,
        String(label).trim(),
        String(item_sub_label || label).trim(),
        String(item_prefix || 'Item').trim(),
        String(title).trim(),
        JSON.stringify(Array.isArray(keywords) ? keywords : []),
        JSON.stringify(tips),
        Number(sort_order || 0),
        is_active != null ? Number(is_active) : 1,
      ]
    );
    return res.status(201).json({ success: true, id: result.insertId, message: 'Tips kategori baru berhasil ditambahkan' });
  } catch (error) {
    console.error('[pos-master/createCareReportTip]', error.message);
    return res.status(500).json({ message: 'Gagal menambahkan tips kategori' });
  }
};

export const updateCareReportTip = async (req, res) => {
  const { id } = req.params;
  const { label, item_sub_label, item_prefix, title, keywords, tips, sort_order, is_active } = req.body;
  try {
    const [[existing]] = await cleanoxPool.query(`SELECT id FROM mst_care_report_tips WHERE id = ? LIMIT 1`, [id]);
    if (!existing) {
      return res.status(404).json({ message: 'Tips tidak ditemukan' });
    }
    await cleanoxPool.query(
      `UPDATE mst_care_report_tips
       SET label = COALESCE(?, label),
           item_sub_label = COALESCE(?, item_sub_label),
           item_prefix = COALESCE(?, item_prefix),
           title = COALESCE(?, title),
           keywords = COALESCE(?, keywords),
           tips = COALESCE(?, tips),
           sort_order = COALESCE(?, sort_order),
           is_active = COALESCE(?, is_active),
           updated_at = CURRENT_TIMESTAMP(0)
       WHERE id = ?`,
      [
        label != null ? String(label).trim() : null,
        item_sub_label != null ? String(item_sub_label).trim() : null,
        item_prefix != null ? String(item_prefix).trim() : null,
        title != null ? String(title).trim() : null,
        keywords ? JSON.stringify(keywords) : null,
        tips ? JSON.stringify(tips) : null,
        sort_order != null ? Number(sort_order) : null,
        is_active != null ? Number(is_active) : null,
        id
      ]
    );
    return res.json({ success: true, message: 'Tips berhasil diperbarui' });
  } catch (error) {
    console.error('[pos-master/updateCareReportTip]', error.message);
    return res.status(500).json({ message: 'Gagal memperbarui tips' });
  }
};

export const deleteCareReportTip = async (req, res) => {
  const { id } = req.params;
  try {
    const [[existing]] = await cleanoxPool.query(`SELECT id FROM mst_care_report_tips WHERE id = ? LIMIT 1`, [id]);
    if (!existing) {
      return res.status(404).json({ message: 'Tips tidak ditemukan' });
    }
    await cleanoxPool.query(`DELETE FROM mst_care_report_tips WHERE id = ?`, [id]);
    return res.json({ success: true, message: 'Tips kategori berhasil dihapus' });
  } catch (error) {
    console.error('[pos-master/deleteCareReportTip]', error.message);
    return res.status(500).json({ message: 'Gagal menghapus tips kategori' });
  }
};


