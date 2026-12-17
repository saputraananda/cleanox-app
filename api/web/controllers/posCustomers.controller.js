import cleanoxPool, { aloraPool } from '../../shared/db/cleanox.js';
import {
  isBlankAddress,
  resolveLegacyAddress,
} from '../../shared/utils/posCustomerAddress.js';
import { assertValidWaschenReferralEmployeeName } from '../../shared/utils/waschenReferralEmployee.js';
import {
  assertValidWaschenReferralBranch,
  getWaschenReferralBranchEmployeeIds,
  isEmployeeInWaschenReferralBranch,
  listWaschenReferralBranches,
} from '../../shared/config/waschenReferralBranches.js';
import { getActiveCutoffPeriod, resolveCutoffPeriod } from '../../shared/utils/posCutoffPeriod.js';
import { normalizePhoneNumber, phoneSearchTerms } from '../../shared/utils/normalizePhoneNumber.js';
import {
  getMemberBalances,
  getMemberWalletBalance,
  getMyWaschenCustomer,
  maskPhoneNumber,
  searchMyWaschenCustomers,
} from '../../shared/utils/myWaschenBalance.js';

export function buildCustomerAddressText({
  street_detail,
  house_number,
  village_name,
  district_name,
  regency_name,
  province_name,
  address_note,
}) {
  const parts = [];
  const street = [street_detail, house_number ? `No. ${house_number}` : null]
    .filter(Boolean)
    .join(' ');
  if (street) parts.push(street);
  if (village_name) parts.push(village_name);
  if (district_name) parts.push(district_name);
  if (regency_name) parts.push(regency_name);
  if (province_name) parts.push(province_name);

  let text = parts.join(', ');
  if (address_note) {
    text = text ? `${text}. Patokan: ${address_note}` : `Patokan: ${address_note}`;
  }
  return text || null;
}

export async function resolveWilayahNames({
  province_id,
  regency_id,
  district_id,
  village_id,
}) {
  const [provinceRows, regencyRows, districtRows, villageRows] = await Promise.all([
    province_id
      ? cleanoxPool.query(`SELECT id, name FROM mst_provinces WHERE id = ? LIMIT 1`, [province_id])
      : Promise.resolve([[]]),
    regency_id
      ? cleanoxPool.query(
          `SELECT id, province_id, name FROM mst_regencies WHERE id = ? LIMIT 1`,
          [regency_id]
        )
      : Promise.resolve([[]]),
    district_id
      ? cleanoxPool.query(
          `SELECT id, regency_id, name FROM mst_districts WHERE id = ? LIMIT 1`,
          [district_id]
        )
      : Promise.resolve([[]]),
    village_id
      ? cleanoxPool.query(
          `SELECT id, district_id, name FROM mst_villages WHERE id = ? LIMIT 1`,
          [village_id]
        )
      : Promise.resolve([[]]),
  ]);

  const province = provinceRows[0]?.[0] || null;
  const regency = regencyRows[0]?.[0] || null;
  const district = districtRows[0]?.[0] || null;
  const village = villageRows[0]?.[0] || null;

  if (regency_id && province_id && regency && Number(regency.province_id) !== Number(province_id)) {
    throw new Error('Kabupaten/kota tidak sesuai dengan provinsi');
  }
  if (district_id && regency_id && district && Number(district.regency_id) !== Number(regency_id)) {
    throw new Error('Kecamatan tidak sesuai dengan kabupaten/kota');
  }
  if (village_id && district_id && village && Number(village.district_id) !== Number(district_id)) {
    throw new Error('Kelurahan tidak sesuai dengan kecamatan');
  }

  return {
    province_name: province?.name || null,
    regency_name: regency?.name || null,
    district_name: district?.name || null,
    village_name: village?.name || null,
  };
}

function toNullableInt(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function toNullableDate(value) {
  if (!value) return null;
  const text = String(value).trim();
  return text || null;
}

function toNullableText(value, label, maxLength = 150) {
  const text = value == null ? '' : String(value).trim();
  if (!text) return null;
  if (text.length > maxLength) {
    throw Object.assign(new Error(`${label} maksimal ${maxLength} karakter`), { status: 400 });
  }
  return text;
}

function toChildrenCount(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  if (!Number.isInteger(num) || num < 0 || num > 99) {
    throw Object.assign(new Error('Jumlah anak harus berupa angka 0 sampai 99'), { status: 400 });
  }
  return num;
}

function toBooleanFlag(value) {
  return value === true || value === 1 || value === '1' || value === 'true' ? 1 : 0;
}

async function resolveWaschenReferralEmployee(
  referralSourceId,
  referralWaschenBranchRaw,
  referralEmployeeId,
  referralEmployeeNameRaw
) {
  let referralSource = null;
  if (referralSourceId) {
    const [refRows] = await cleanoxPool.query(
      `SELECT id, code, name
       FROM mst_referral_sources
       WHERE id = ? AND COALESCE(status, 'Aktif') = 'Aktif'
       LIMIT 1`,
      [referralSourceId]
    );
    if (!refRows.length) {
      throw Object.assign(new Error('Sumber info Cleanox tidak valid'), { status: 400 });
    }
    referralSource = refRows[0];
  }

  const isWaschen = String(referralSource?.code || '').toLowerCase() === 'waschen';

  if (!isWaschen) {
    return {
      referral_source_id: referralSourceId,
      referral_employee_id: null,
      referral_employee_name: null,
      referral_waschen_branch: null,
    };
  }

  const branch = assertValidWaschenReferralBranch(referralWaschenBranchRaw);
  const manualNameRaw =
    referralEmployeeNameRaw == null ? '' : String(referralEmployeeNameRaw).trim();
  const hasManualName = manualNameRaw.length > 0;

  if (referralEmployeeId) {
    if (!isEmployeeInWaschenReferralBranch(referralEmployeeId, branch.code)) {
      throw Object.assign(new Error('Pegawai Waschen tidak terdaftar di cabang terpilih'), {
        status: 400,
      });
    }

    const [empRows] = await aloraPool.query(
      `SELECT employee_id, full_name
       FROM mst_employee
       WHERE employee_id = ?
         AND company_id = 5
         AND exit_date IS NULL
       LIMIT 1`,
      [referralEmployeeId]
    );

    if (!empRows.length) {
      throw Object.assign(new Error('Pegawai Waschen tidak valid atau sudah tidak aktif'), {
        status: 400,
      });
    }

    return {
      referral_source_id: referralSourceId,
      referral_employee_id: Number(empRows[0].employee_id),
      referral_employee_name: empRows[0].full_name || null,
      referral_waschen_branch: branch.code,
    };
  }

  if (hasManualName) {
    const manualName = assertValidWaschenReferralEmployeeName(manualNameRaw);
    return {
      referral_source_id: referralSourceId,
      referral_employee_id: null,
      referral_employee_name: manualName,
      referral_waschen_branch: branch.code,
    };
  }

  throw Object.assign(new Error('Pegawai Waschen wajib dipilih'), { status: 400 });
}

export async function normalizeCustomerPayload(body) {
  const name = String(body.name || '').trim();
  if (!name) {
    throw Object.assign(new Error('Nama customer wajib diisi'), { status: 400 });
  }

  const phone = normalizePhoneNumber(body.phone);
  const tier =
    body.tier === undefined || body.tier === null || String(body.tier).trim() === ''
      ? null
      : String(body.tier).trim();
  const status = String(body.status || 'Aktif').trim() || 'Aktif';
  const birth_date = toNullableDate(body.birth_date);
  const spouse_occupation = toNullableText(body.spouse_occupation, 'Pekerjaan suami/istri');
  const children_count = toChildrenCount(body.children_count);
  const has_baby = toBooleanFlag(body.has_baby);
  const children_occupation = toNullableText(body.children_occupation, 'Pekerjaan anak');
  const province_id = toNullableInt(body.province_id);
  const regency_id = toNullableInt(body.regency_id);
  const district_id = toNullableInt(body.district_id);
  const village_id = toNullableInt(body.village_id);
  const house_number = String(body.house_number || '').trim() || null;
  const street_detail = String(body.street_detail || '').trim() || null;
  const address_note = String(body.address_note || '').trim() || null;
  const referral_source_id = toNullableInt(body.referral_source_id);
  const referral_employee_id = toNullableInt(body.referral_employee_id);
  const referral_employee_name_raw =
    body.referral_employee_name == null ? null : String(body.referral_employee_name);
  const referral_waschen_branch_raw =
    body.referral_waschen_branch == null ? null : String(body.referral_waschen_branch);

  const wilayah = await resolveWilayahNames({
    province_id,
    regency_id,
    district_id,
    village_id,
  });

  const referral = await resolveWaschenReferralEmployee(
    referral_source_id,
    referral_waschen_branch_raw,
    referral_employee_id,
    referral_employee_name_raw
  );

  const address = buildCustomerAddressText({
    street_detail,
    house_number,
    address_note,
    ...wilayah,
  });

  return {
    name,
    phone,
    address,
    birth_date,
    spouse_occupation,
    children_count,
    has_baby,
    children_occupation,
    province_id,
    regency_id,
    district_id,
    village_id,
    house_number,
    street_detail,
    address_note,
    referral_source_id: referral.referral_source_id,
    referral_employee_id: referral.referral_employee_id,
    referral_employee_name: referral.referral_employee_name,
    referral_waschen_branch: referral.referral_waschen_branch,
    tier,
    status,
  };
}

const CUSTOMER_SELECT = `
  c.id,
  c.name,
  c.phone,
  c.address,
  c.birth_date,
  c.spouse_occupation,
  c.children_count,
  c.has_baby,
  c.children_occupation,
  c.province_id,
  c.regency_id,
  c.district_id,
  c.village_id,
  c.house_number,
  c.street_detail,
  c.address_note,
  c.referral_source_id,
  c.referral_employee_id,
  c.referral_employee_name,
  c.referral_waschen_branch,
  c.tier,
  c.status,
  c.created_at,
  c.updated_at,
  p.name AS province_name,
  r.name AS regency_name,
  d.name AS district_name,
  v.name AS village_name,
  rs.code AS referral_source_code,
  rs.name AS referral_source_name,
  COUNT(t.id) AS transaction_count
`;

const CUSTOMER_JOINS = `
  FROM mst_customers c
  LEFT JOIN mst_provinces p ON p.id = c.province_id
  LEFT JOIN mst_regencies r ON r.id = c.regency_id
  LEFT JOIN mst_districts d ON d.id = c.district_id
  LEFT JOIN mst_villages v ON v.id = c.village_id
  LEFT JOIN mst_referral_sources rs ON rs.id = c.referral_source_id
  LEFT JOIN tr_transactions t ON t.customer_id = c.id
`;

const CUSTOMER_GROUP = `
  c.id, c.name, c.phone, c.address, c.birth_date, c.spouse_occupation, c.children_count,
  c.has_baby, c.children_occupation, c.province_id, c.regency_id, c.district_id,
  c.village_id, c.house_number, c.street_detail, c.address_note, c.referral_source_id,
  c.referral_employee_id, c.referral_employee_name, c.referral_waschen_branch, c.tier,
  c.status, c.created_at, c.updated_at, p.name, r.name, d.name, v.name, rs.code, rs.name
`;

const UNIFIED_CUSTOMER_SELECT = `
  v.source_system,
  v.id,
  v.legacy_id_konsumen,
  v.name,
  v.phone,
  v.address,
  v.birth_date,
  v.tier,
  v.status,
  v.outlet,
  v.registered_at,
  v.legacy_transaction_count,
  v.legacy_transaction_nominal,
  v.last_transaction_at,
  v.pos_transaction_count,
  v.needs_ensure,
  rs.name AS referral_source_name,
  rs.code AS referral_source_code,
  c.mywaschen_customer_id
`;

/** Saldo untuk baris terhubung; MyWaschen tidak terjangkau tidak boleh menggagalkan daftar customer. */
async function readMyWaschenBalances(rows) {
  const ids = rows.map((row) => Number(row.mywaschen_customer_id)).filter(Boolean);
  try {
    return await getMemberBalances(ids);
  } catch (error) {
    console.error('[posCustomers/readMyWaschenBalances]', error.message);
    return new Map();
  }
}

function mapUnifiedCustomerRow(row) {
  const legacyCount = Number(row.legacy_transaction_count || 0);
  const posCount = Number(row.pos_transaction_count || 0);
  return {
    source_system: row.source_system,
    id: row.id != null ? Number(row.id) : null,
    legacy_id_konsumen: row.legacy_id_konsumen || null,
    name: row.name,
    phone: row.phone || null,
    address: row.address || null,
    birth_date: row.birth_date || null,
    tier: row.tier || null,
    status: row.status || 'Aktif',
    outlet: row.outlet || null,
    registered_at: row.registered_at || null,
    legacy_transaction_count: legacyCount,
    legacy_transaction_nominal: Number(row.legacy_transaction_nominal || 0),
    pos_transaction_count: posCount,
    last_transaction_at: row.last_transaction_at || null,
    transaction_count: legacyCount + posCount,
    needs_ensure: Boolean(Number(row.needs_ensure || 0)),
    referral_source_name: row.referral_source_name || null,
    referral_source_code: row.referral_source_code || null,
    mywaschen_linked: row.mywaschen_customer_id != null,
  };
}

async function fetchPosCustomerDetailById(id) {
  const [rows] = await cleanoxPool.query(
    `SELECT ${CUSTOMER_SELECT}
     ${CUSTOMER_JOINS}
     WHERE c.id = ?
     GROUP BY ${CUSTOMER_GROUP}
     LIMIT 1`,
    [id]
  );
  return rows[0] ? mapCustomerRow(rows[0]) : null;
}

async function fetchCustomerHistory(posCustomerId) {
  const [rows] = await cleanoxPool.query(
    `SELECT
       pos_customer_id,
       source_system,
       reference_no,
       line_key,
       transaction_date,
       completed_date,
       outlet,
       item_name,
       qty,
       unit_label,
       line_total,
       transaction_total,
       payment_status,
       service_type,
       pos_transaction_id,
       pos_transaction_status
     FROM v_customer_transaction_history
     WHERE pos_customer_id = ?
     ORDER BY transaction_date DESC, reference_no DESC, line_key ASC
     LIMIT 500`,
    [posCustomerId]
  );

  const history = rows.map((row) => ({
    ...row,
    pos_customer_id: Number(row.pos_customer_id),
    line_key: Number(row.line_key),
    qty: Number(row.qty),
    line_total: Number(row.line_total),
    transaction_total: Number(row.transaction_total),
    pos_transaction_id: row.pos_transaction_id != null ? Number(row.pos_transaction_id) : null,
  }));

  const legacyLines = history.filter((row) => row.source_system === 'smartlink').length;
  const posLines = history.filter((row) => row.source_system === 'pos').length;
  const legacyNota = new Set(
    history.filter((row) => row.source_system === 'smartlink').map((row) => row.reference_no)
  ).size;
  const posTransactions = new Set(
    history.filter((row) => row.source_system === 'pos').map((row) => row.reference_no)
  ).size;

  return {
    history,
    history_summary: {
      legacy_lines: legacyLines,
      pos_lines: posLines,
      legacy_nota_count: legacyNota,
      pos_transaction_count: posTransactions,
    },
  };
}

function mapCustomerRow(row) {
  return {
    ...row,
    children_count: row.children_count == null ? null : Number(row.children_count),
    has_baby: Boolean(Number(row.has_baby || 0)),
    transaction_count: Number(row.transaction_count || 0),
  };
}

export const getWaschenReferralBranches = async (_req, res) => {
  try {
    return res.json({ branches: listWaschenReferralBranches() });
  } catch (error) {
    console.error('[posCustomers/getWaschenReferralBranches]', error.message);
    return res.status(500).json({ message: 'Gagal memuat cabang Waschen' });
  }
};

export const getWaschenEmployees = async (req, res) => {
  try {
    const branch = String(req.query.branch || '').trim();
    if (!branch) {
      return res.status(400).json({ message: 'Cabang Waschen wajib dipilih' });
    }

    const branchConfig = assertValidWaschenReferralBranch(branch);
    const employeeIds = getWaschenReferralBranchEmployeeIds(branch);

    if (!employeeIds.length) {
      return res.json({ branch: branchConfig.code, employees: [] });
    }

    const placeholders = employeeIds.map(() => '?').join(', ');
    const [rows] = await aloraPool.query(
      `SELECT employee_id, full_name
       FROM mst_employee
       WHERE company_id = 5
         AND exit_date IS NULL
         AND employee_id IN (${placeholders})
       ORDER BY full_name ASC`,
      employeeIds
    );

    return res.json({
      branch: branchConfig.code,
      employees: rows.map((row) => ({
        employee_id: Number(row.employee_id),
        full_name: row.full_name,
      })),
    });
  } catch (error) {
    console.error('[posCustomers/getWaschenEmployees]', error.message);
    return res.status(error.status || 500).json({
      message: error.message || 'Gagal memuat pegawai Waschen',
    });
  }
};

export const getPosCustomers = async (req, res) => {
  try {
    const search = String(req.query.search || '').trim();
    const status = String(req.query.status || '').trim();
    const source = String(req.query.source || 'all').trim().toLowerCase();
    const page = Math.max(1, Number(req.query.page || 1) || 1);
    const requestedPageSize = Number(req.query.page_size || 10) || 10;
    const pageSize = Math.min(50, Math.max(1, requestedPageSize));
    const offset = (page - 1) * pageSize;
    const params = [];
    const conditions = [];

    // Sembunyikan customer KMP secara default
    conditions.push("v.name NOT LIKE '%kmp%'");

    if (status) {
      conditions.push(`COALESCE(v.status, 'Aktif') = ?`);
      params.push(status);
    }

    if (source === 'smartlink') {
      conditions.push("v.source_system = 'smartlink'");
    } else if (source === 'pos') {
      conditions.push("v.source_system IN ('pos', 'pos_legacy')");
    }

    if (search) {
      conditions.push(`(
        v.name LIKE ?
        OR COALESCE(v.phone, '') LIKE ?
        OR COALESCE(v.phone, '') LIKE ?
        OR COALESCE(v.address, '') LIKE ?
      )`);
      const [phoneTerm, altPhoneTerm] = phoneSearchTerms(search);
      params.push(`%${search}%`, `%${phoneTerm}%`, `%${altPhoneTerm}%`, `%${search}%`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const joins = `
      FROM v_customers_unified v
      LEFT JOIN mst_customers c ON c.id = v.id
      LEFT JOIN mst_referral_sources rs ON rs.id = c.referral_source_id
    `;

    const [countRows] = await cleanoxPool.query(
      `SELECT COUNT(*) AS total
       FROM v_customers_unified v
       ${where}`,
      params
    );

    const [rows] = await cleanoxPool.query(
      `SELECT ${UNIFIED_CUSTOMER_SELECT}
       ${joins}
       ${where}
       ORDER BY (COALESCE(v.legacy_transaction_count, 0) + COALESCE(v.pos_transaction_count, 0)) DESC,
                v.name ASC
       LIMIT ?
       OFFSET ?`,
      [...params, pageSize, offset]
    );

    const totalItems = Number(countRows[0]?.total || 0);
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize) || 1);
    const myWaschenBalances = await readMyWaschenBalances(rows);

    return res.json({
      customers: rows.map((row) => ({
        ...mapUnifiedCustomerRow(row),
        mywaschen_balance: myWaschenBalances.get(Number(row.mywaschen_customer_id)) ?? null,
      })),
      pagination: {
        page,
        page_size: pageSize,
        total_items: totalItems,
        total_pages: totalPages,
      },
    });
  } catch (error) {
    console.error('[posCustomers/getPosCustomers]', error.message);
    return res.status(500).json({ message: 'Gagal memuat data customer' });
  }
};

export const ensureLegacyCustomer = async (req, res) => {
  const idKonsumen = String(req.body?.id_konsumen || '').trim();
  if (!idKonsumen) {
    return res.status(400).json({ message: 'id_konsumen wajib diisi' });
  }

  try {
    const [existingRows] = await cleanoxPool.query(
      `SELECT id FROM mst_customers WHERE legacy_id_konsumen = ? LIMIT 1`,
      [idKonsumen]
    );

    if (existingRows.length) {
      let customer = await fetchPosCustomerDetailById(Number(existingRows[0].id));
      if (!customer) {
        return res.status(404).json({ message: 'Customer POS tidak ditemukan' });
      }

      if (isBlankAddress(customer.address)) {
        const resolved = await resolveLegacyAddress({
          idKonsumen,
          name: customer.name,
          phone: customer.phone,
        });
        if (resolved) {
          await cleanoxPool.query(
            `UPDATE mst_customers
             SET address = ?, updated_at = CURRENT_TIMESTAMP(0)
             WHERE id = ?`,
            [resolved, customer.id]
          );
          customer = await fetchPosCustomerDetailById(Number(customer.id));
        }
      }

      return res.json({ customer, created: false });
    }

    const [legacyRows] = await cleanoxPool.query(
      `SELECT
         id_konsumen,
         nama,
         nomor_telpon,
         alamat,
         tanggal_lahir,
         member,
         is_active
       FROM cleanox_smartlink.customer_cleanox
       WHERE id_konsumen = ? AND is_active = 1
       LIMIT 1`,
      [idKonsumen]
    );

    if (!legacyRows.length) {
      return res.status(404).json({ message: 'Customer Smartlink tidak ditemukan' });
    }

    const legacy = legacyRows[0];
    const name = String(legacy.nama || '').trim();
    if (!name) {
      return res.status(400).json({ message: 'Nama customer Smartlink tidak valid' });
    }

    const resolvedAddress = await resolveLegacyAddress({
      idKonsumen,
      name,
      phone: legacy.nomor_telpon || null,
    });

    try {
      const [result] = await cleanoxPool.query(
        `INSERT INTO mst_customers
          (legacy_id_konsumen, name, phone, address, birth_date, tier, status)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          idKonsumen,
          name,
          normalizePhoneNumber(legacy.nomor_telpon),
          resolvedAddress,
          legacy.tanggal_lahir || null,
          legacy.member || null,
          legacy.is_active === 1 ? 'Aktif' : 'Nonaktif',
        ]
      );

      const customer = await fetchPosCustomerDetailById(Number(result.insertId));
      return res.status(201).json({ customer, created: true });
    } catch (insertError) {
      if (insertError.code !== 'ER_DUP_ENTRY') {
        throw insertError;
      }

      const [dupRows] = await cleanoxPool.query(
        `SELECT id FROM mst_customers WHERE legacy_id_konsumen = ? LIMIT 1`,
        [idKonsumen]
      );
      if (!dupRows.length) {
        throw insertError;
      }

      let customer = await fetchPosCustomerDetailById(Number(dupRows[0].id));
      if (customer && isBlankAddress(customer.address) && resolvedAddress) {
        await cleanoxPool.query(
          `UPDATE mst_customers
           SET address = ?, updated_at = CURRENT_TIMESTAMP(0)
           WHERE id = ?`,
          [resolvedAddress, customer.id]
        );
        customer = await fetchPosCustomerDetailById(Number(customer.id));
      }
      return res.json({ customer, created: false });
    }
  } catch (error) {
    console.error('[posCustomers/ensureLegacyCustomer]', error.message);
    return res.status(error.status || 500).json({
      message: error.message || 'Gagal menyiapkan customer Smartlink',
    });
  }
};

export const patchPosCustomerAddress = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!id) {
      return res.status(400).json({ message: 'ID customer tidak valid' });
    }

    const address = String(req.body?.address || '').trim();
    if (isBlankAddress(address) || address.length < 3) {
      return res.status(400).json({
        message: 'Alamat wajib diisi minimal 3 karakter',
      });
    }

    const existing = await fetchPosCustomerDetailById(id);
    if (!existing) {
      return res.status(404).json({ message: 'Customer tidak ditemukan' });
    }

    await cleanoxPool.query(
      `UPDATE mst_customers
       SET address = ?, updated_at = CURRENT_TIMESTAMP(0)
       WHERE id = ?`,
      [address, id]
    );

    const customer = await fetchPosCustomerDetailById(id);
    return res.json({ customer });
  } catch (error) {
    console.error('[posCustomers/patchPosCustomerAddress]', error.message);
    return res.status(500).json({ message: 'Gagal memperbarui alamat customer' });
  }
};

export async function fetchCustomerAddresses(customerId) {
  const [rows] = await cleanoxPool.query(
    `SELECT
       a.id,
       a.customer_id,
       a.label,
       a.recipient_name,
       a.recipient_phone,
       a.province_id,
       a.regency_id,
       a.district_id,
       a.village_id,
       a.house_number,
       a.street_detail,
       a.address_note,
       a.address,
       a.is_primary,
       a.created_at,
       a.updated_at,
       p.name AS province_name,
       r.name AS regency_name,
       d.name AS district_name,
       v.name AS village_name
     FROM mst_customer_addresses a
     LEFT JOIN mst_provinces p ON p.id = a.province_id
     LEFT JOIN mst_regencies r ON r.id = a.regency_id
     LEFT JOIN mst_districts d ON d.id = a.district_id
     LEFT JOIN mst_villages v ON v.id = a.village_id
     WHERE a.customer_id = ? AND a.is_active = 1
     ORDER BY a.is_primary DESC, a.id ASC`,
    [customerId]
  );
  return rows.map((r) => ({ ...r, is_primary: Boolean(r.is_primary) }));
}

export const getPosCustomerDetail = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!id) {
      return res.status(400).json({ message: 'ID customer tidak valid' });
    }

    const customer = await fetchPosCustomerDetailById(id);
    if (!customer) {
      return res.status(404).json({ message: 'Customer tidak ditemukan' });
    }

    const [addresses, historyData] = await Promise.all([
      fetchCustomerAddresses(id),
      fetchCustomerHistory(id),
    ]);

    return res.json({
      customer,
      addresses,
      history: historyData.history,
      history_summary: historyData.history_summary,
    });
  } catch (error) {
    console.error('[posCustomers/getPosCustomerDetail]', error.message);
    return res.status(500).json({ message: 'Gagal memuat detail customer' });
  }
};

const CUTOFF_PERIOD_PATTERN = /^(\d{4})-(\d{2})$/;

/** 'all' → null (tanpa filter); kosong → periode cut off aktif; 'YYYY-MM' → periode tersebut. */
function resolveRequestedCutoffPeriod(periodParam) {
  if (periodParam === 'all') return null;
  if (!periodParam) {
    const { yr, mo } = getActiveCutoffPeriod();
    return resolveCutoffPeriod('bulan', { year: yr, month: mo });
  }
  const match = CUTOFF_PERIOD_PATTERN.exec(periodParam);
  if (!match) throw new Error('Periode tidak valid');
  return resolveCutoffPeriod('bulan', { year: match[1], month: match[2] });
}

export const getPosCustomerTransactions = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!id) {
      return res.status(400).json({ message: 'ID customer tidak valid' });
    }

    let period;
    try {
      period = resolveRequestedCutoffPeriod(String(req.query.period || '').trim());
    } catch {
      return res.status(400).json({ message: 'Periode tidak valid' });
    }

    const [customerRows] = await cleanoxPool.query(
      `SELECT id, name FROM mst_customers WHERE id = ? LIMIT 1`,
      [id]
    );
    if (!customerRows[0]) {
      return res.status(404).json({ message: 'Customer tidak ditemukan' });
    }

    // Periode cut off (26 s/d 25): tanggal >= 26 masuk bulan berikutnya
    const [periodRows] = await cleanoxPool.query(
      `SELECT DISTINCT
         CASE WHEN DAY(service_date) >= 26 THEN YEAR(DATE_ADD(service_date, INTERVAL 1 MONTH)) ELSE YEAR(service_date) END AS yr,
         CASE WHEN DAY(service_date) >= 26 THEN MONTH(DATE_ADD(service_date, INTERVAL 1 MONTH)) ELSE MONTH(service_date) END AS mo
       FROM tr_transactions
       WHERE customer_id = ? AND service_date IS NOT NULL
       ORDER BY yr DESC, mo DESC`,
      [id]
    );
    const periods = periodRows.map((row) => ({ yr: Number(row.yr), mo: Number(row.mo) }));
    const activePeriod = getActiveCutoffPeriod();
    if (!periods.some((row) => row.yr === activePeriod.yr && row.mo === activePeriod.mo)) {
      periods.push({ yr: activePeriod.yr, mo: activePeriod.mo });
      periods.sort((a, b) => b.yr - a.yr || b.mo - a.mo);
    }

    const dateFilterSql = period ? 'AND DATE(service_date) BETWEEN ? AND ?' : '';
    const [transactionRows] = await cleanoxPool.query(
      `SELECT id, transaction_no, service_date, service_mode, status, payment_status,
              final_amount, paid_amount, total_people
       FROM tr_transactions
       WHERE customer_id = ? ${dateFilterSql}
       ORDER BY service_date DESC, id DESC`,
      period ? [id, period.date_start, period.date_end] : [id]
    );

    const itemsByTransaction = new Map();
    if (transactionRows.length > 0) {
      const [itemRows] = await cleanoxPool.query(
        `SELECT ti.id, ti.transaction_id, COALESCE(s.name, '-') AS service_name,
                ti.qty, ti.unit_label, ti.line_total
         FROM tr_transaction_items ti
         LEFT JOIN mst_services s ON s.id = ti.service_id
         WHERE ti.transaction_id IN (?)
         ORDER BY ti.id`,
        [transactionRows.map((row) => row.id)]
      );
      for (const item of itemRows) {
        const items = itemsByTransaction.get(item.transaction_id) || [];
        items.push({
          id: Number(item.id),
          service_name: item.service_name,
          qty: Number(item.qty),
          unit_label: item.unit_label,
          line_total: Number(item.line_total),
        });
        itemsByTransaction.set(item.transaction_id, items);
      }
    }

    const transactions = transactionRows.map((row) => ({
      id: Number(row.id),
      transaction_no: row.transaction_no,
      service_date: row.service_date,
      service_mode: row.service_mode,
      status: row.status,
      payment_status: row.payment_status,
      final_amount: Number(row.final_amount || 0),
      paid_amount: Number(row.paid_amount || 0),
      total_people: row.total_people == null ? null : Number(row.total_people),
      items: itemsByTransaction.get(row.id) || [],
    }));

    return res.json({
      customer: { id: Number(customerRows[0].id), name: customerRows[0].name },
      period: period
        ? { yr: period.year, mo: period.month, date_start: period.date_start, date_end: period.date_end }
        : null,
      periods,
      transactions,
      total: transactions.length,
    });
  } catch (error) {
    console.error('[posCustomers/getPosCustomerTransactions]', error.message);
    return res.status(500).json({ message: 'Gagal memuat transaksi customer' });
  }
};

export const createPosCustomer = async (req, res) => {
  try {
    const payload = await normalizeCustomerPayload(req.body);

    const [result] = await cleanoxPool.query(
      `INSERT INTO mst_customers
        (name, phone, address, birth_date, spouse_occupation, children_count, has_baby,
         children_occupation, province_id, regency_id, district_id, village_id,
         house_number, street_detail, address_note, referral_source_id, referral_employee_id,
         referral_employee_name, referral_waschen_branch, tier, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        payload.name,
        payload.phone,
        payload.address,
        payload.birth_date,
        payload.spouse_occupation,
        payload.children_count,
        payload.has_baby,
        payload.children_occupation,
        payload.province_id,
        payload.regency_id,
        payload.district_id,
        payload.village_id,
        payload.house_number,
        payload.street_detail,
        payload.address_note,
        payload.referral_source_id,
        payload.referral_employee_id,
        payload.referral_employee_name,
        payload.referral_waschen_branch,
        payload.tier,
        payload.status,
      ]
    );

    const newCustomerId = result.insertId;

    if (payload.address) {
      await cleanoxPool.query(
        `INSERT INTO mst_customer_addresses
          (customer_id, label, province_id, regency_id, district_id, village_id,
           house_number, street_detail, address_note, address, is_primary, is_active)
         VALUES (?, 'Rumah', ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)`,
        [
          newCustomerId,
          payload.province_id,
          payload.regency_id,
          payload.district_id,
          payload.village_id,
          payload.house_number,
          payload.street_detail,
          payload.address_note,
          payload.address,
        ]
      );
    }

    return res.status(201).json({
      message: 'Customer berhasil ditambahkan',
      customer: {
        id: newCustomerId,
        ...payload,
        transaction_count: 0,
      },
    });
  } catch (error) {
    console.error('[posCustomers/createPosCustomer]', error.message);
    return res.status(error.status || 500).json({
      message: error.message || 'Gagal menambah customer',
    });
  }
};

export const updatePosCustomer = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!id) {
      return res.status(400).json({ message: 'ID customer tidak valid' });
    }

    const [existing] = await cleanoxPool.query(
      `SELECT id FROM mst_customers WHERE id = ? LIMIT 1`,
      [id]
    );
    if (!existing.length) {
      return res.status(404).json({ message: 'Customer tidak ditemukan' });
    }

    const payload = await normalizeCustomerPayload(req.body);

    await cleanoxPool.query(
      `UPDATE mst_customers
       SET name = ?, phone = ?, address = ?, birth_date = ?, spouse_occupation = ?,
           children_count = ?, has_baby = ?, children_occupation = ?, province_id = ?, regency_id = ?,
           district_id = ?, village_id = ?, house_number = ?, street_detail = ?, address_note = ?,
           referral_source_id = ?, referral_employee_id = ?, referral_employee_name = ?,
           referral_waschen_branch = ?, tier = ?, status = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        payload.name,
        payload.phone,
        payload.address,
        payload.birth_date,
        payload.spouse_occupation,
        payload.children_count,
        payload.has_baby,
        payload.children_occupation,
        payload.province_id,
        payload.regency_id,
        payload.district_id,
        payload.village_id,
        payload.house_number,
        payload.street_detail,
        payload.address_note,
        payload.referral_source_id,
        payload.referral_employee_id,
        payload.referral_employee_name,
        payload.referral_waschen_branch,
        payload.tier,
        payload.status,
        id,
      ]
    );

    return res.json({
      message: 'Customer berhasil diperbarui',
      customer: { id, ...payload },
    });
  } catch (error) {
    console.error('[posCustomers/updatePosCustomer]', error.message);
    return res.status(error.status || 500).json({
      message: error.message || 'Gagal memperbarui customer',
    });
  }
};

export const getPosCustomerAddresses = async (req, res) => {
  try {
    const customerId = Number(req.params.id);
    if (!customerId) {
      return res.status(400).json({ message: 'ID customer tidak valid' });
    }
    const addresses = await fetchCustomerAddresses(customerId);
    return res.json({ addresses });
  } catch (error) {
    console.error('[posCustomers/getPosCustomerAddresses]', error.message);
    return res.status(500).json({ message: 'Gagal memuat daftar alamat customer' });
  }
};

export const createPosCustomerAddress = async (req, res) => {
  const connection = await cleanoxPool.getConnection();
  try {
    const customerId = Number(req.params.id);
    if (!customerId) {
      return res.status(400).json({ message: 'ID customer tidak valid' });
    }

    const [custRows] = await connection.query(
      `SELECT id FROM mst_customers WHERE id = ? LIMIT 1`,
      [customerId]
    );
    if (!custRows.length) {
      return res.status(404).json({ message: 'Customer tidak ditemukan' });
    }

    const label = String(req.body.label || 'Rumah').trim() || 'Rumah';
    const recipient_name = req.body.recipient_name ? String(req.body.recipient_name).trim() : null;
    const recipient_phone = normalizePhoneNumber(req.body.recipient_phone);
    const province_id = toNullableInt(req.body.province_id);
    const regency_id = toNullableInt(req.body.regency_id);
    const district_id = toNullableInt(req.body.district_id);
    const village_id = toNullableInt(req.body.village_id);
    const house_number = String(req.body.house_number || '').trim() || null;
    const street_detail = String(req.body.street_detail || '').trim() || null;
    const address_note = String(req.body.address_note || '').trim() || null;
    let is_primary = toBooleanFlag(req.body.is_primary);

    const wilayah = await resolveWilayahNames({
      province_id,
      regency_id,
      district_id,
      village_id,
    });

    const address = buildCustomerAddressText({
      street_detail,
      house_number,
      address_note,
      ...wilayah,
    });

    if (!address) {
      return res.status(400).json({ message: 'Detail alamat wajib diisi' });
    }

    await connection.beginTransaction();

    const [existingAddrs] = await connection.query(
      `SELECT id FROM mst_customer_addresses WHERE customer_id = ? AND is_active = 1 LIMIT 1`,
      [customerId]
    );
    if (!existingAddrs.length) {
      is_primary = 1;
    }

    if (is_primary === 1) {
      await connection.query(
        `UPDATE mst_customer_addresses SET is_primary = 0 WHERE customer_id = ?`,
        [customerId]
      );
    }

    const [result] = await connection.query(
      `INSERT INTO mst_customer_addresses
        (customer_id, label, recipient_name, recipient_phone, province_id, regency_id,
         district_id, village_id, house_number, street_detail, address_note, address, is_primary, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        customerId,
        label,
        recipient_name,
        recipient_phone,
        province_id,
        regency_id,
        district_id,
        village_id,
        house_number,
        street_detail,
        address_note,
        address,
        is_primary,
      ]
    );

    const insertedId = result.insertId;

    if (is_primary === 1) {
      await connection.query(
        `UPDATE mst_customers
         SET address = ?, province_id = ?, regency_id = ?, district_id = ?, village_id = ?,
             house_number = ?, street_detail = ?, address_note = ?, updated_at = CURRENT_TIMESTAMP(0)
         WHERE id = ?`,
        [
          address,
          province_id,
          regency_id,
          district_id,
          village_id,
          house_number,
          street_detail,
          address_note,
          customerId,
        ]
      );
    }

    await connection.commit();

    return res.status(201).json({
      message: 'Alamat customer berhasil ditambahkan',
      address: {
        id: insertedId,
        customer_id: customerId,
        label,
        recipient_name,
        recipient_phone,
        province_id,
        regency_id,
        district_id,
        village_id,
        house_number,
        street_detail,
        address_note,
        address,
        is_primary: Boolean(is_primary),
        ...wilayah,
      },
    });
  } catch (error) {
    await connection.rollback();
    console.error('[posCustomers/createPosCustomerAddress]', error.message);
    return res.status(error.status || 500).json({
      message: error.message || 'Gagal menambahkan alamat customer',
    });
  } finally {
    connection.release();
  }
};

export const updatePosCustomerAddress = async (req, res) => {
  const connection = await cleanoxPool.getConnection();
  try {
    const customerId = Number(req.params.id);
    const addressId = Number(req.params.addressId);
    if (!customerId || !addressId) {
      return res.status(400).json({ message: 'ID customer atau ID alamat tidak valid' });
    }

    const [existing] = await connection.query(
      `SELECT * FROM mst_customer_addresses WHERE id = ? AND customer_id = ? AND is_active = 1 LIMIT 1`,
      [addressId, customerId]
    );
    if (!existing.length) {
      return res.status(404).json({ message: 'Alamat customer tidak ditemukan' });
    }

    const current = existing[0];
    const label = req.body.label !== undefined ? (String(req.body.label).trim() || 'Rumah') : current.label;
    const recipient_name =
      req.body.recipient_name !== undefined
        ? (String(req.body.recipient_name || '').trim() || null)
        : current.recipient_name;
    const recipient_phone =
      req.body.recipient_phone !== undefined
        ? normalizePhoneNumber(req.body.recipient_phone)
        : current.recipient_phone;
    const province_id =
      req.body.province_id !== undefined ? toNullableInt(req.body.province_id) : current.province_id;
    const regency_id =
      req.body.regency_id !== undefined ? toNullableInt(req.body.regency_id) : current.regency_id;
    const district_id =
      req.body.district_id !== undefined ? toNullableInt(req.body.district_id) : current.district_id;
    const village_id =
      req.body.village_id !== undefined ? toNullableInt(req.body.village_id) : current.village_id;
    const house_number =
      req.body.house_number !== undefined
        ? (String(req.body.house_number || '').trim() || null)
        : current.house_number;
    const street_detail =
      req.body.street_detail !== undefined
        ? (String(req.body.street_detail || '').trim() || null)
        : current.street_detail;
    const address_note =
      req.body.address_note !== undefined
        ? (String(req.body.address_note || '').trim() || null)
        : current.address_note;
    const is_primary =
      req.body.is_primary !== undefined ? toBooleanFlag(req.body.is_primary) : current.is_primary;

    const wilayah = await resolveWilayahNames({
      province_id,
      regency_id,
      district_id,
      village_id,
    });

    const address = buildCustomerAddressText({
      street_detail,
      house_number,
      address_note,
      ...wilayah,
    });

    if (!address) {
      return res.status(400).json({ message: 'Detail alamat wajib diisi' });
    }

    await connection.beginTransaction();

    if (is_primary === 1) {
      await connection.query(
        `UPDATE mst_customer_addresses SET is_primary = 0 WHERE customer_id = ?`,
        [customerId]
      );
    }

    await connection.query(
      `UPDATE mst_customer_addresses
       SET label = ?, recipient_name = ?, recipient_phone = ?, province_id = ?, regency_id = ?,
           district_id = ?, village_id = ?, house_number = ?, street_detail = ?, address_note = ?,
           address = ?, is_primary = ?, updated_at = CURRENT_TIMESTAMP(0)
       WHERE id = ? AND customer_id = ?`,
      [
        label,
        recipient_name,
        recipient_phone,
        province_id,
        regency_id,
        district_id,
        village_id,
        house_number,
        street_detail,
        address_note,
        address,
        is_primary,
        addressId,
        customerId,
      ]
    );

    if (is_primary === 1) {
      await connection.query(
        `UPDATE mst_customers
         SET address = ?, province_id = ?, regency_id = ?, district_id = ?, village_id = ?,
             house_number = ?, street_detail = ?, address_note = ?, updated_at = CURRENT_TIMESTAMP(0)
         WHERE id = ?`,
        [
          address,
          province_id,
          regency_id,
          district_id,
          village_id,
          house_number,
          street_detail,
          address_note,
          customerId,
        ]
      );
    }

    await connection.commit();

    return res.json({
      message: 'Alamat customer berhasil diperbarui',
      address: {
        id: addressId,
        customer_id: customerId,
        label,
        recipient_name,
        recipient_phone,
        province_id,
        regency_id,
        district_id,
        village_id,
        house_number,
        street_detail,
        address_note,
        address,
        is_primary: Boolean(is_primary),
        ...wilayah,
      },
    });
  } catch (error) {
    await connection.rollback();
    console.error('[posCustomers/updatePosCustomerAddress]', error.message);
    return res.status(error.status || 500).json({
      message: error.message || 'Gagal memperbarui alamat customer',
    });
  } finally {
    connection.release();
  }
};

export const setPrimaryPosCustomerAddress = async (req, res) => {
  const connection = await cleanoxPool.getConnection();
  try {
    const customerId = Number(req.params.id);
    const addressId = Number(req.params.addressId);
    if (!customerId || !addressId) {
      return res.status(400).json({ message: 'ID customer atau ID alamat tidak valid' });
    }

    const [existing] = await connection.query(
      `SELECT * FROM mst_customer_addresses WHERE id = ? AND customer_id = ? AND is_active = 1 LIMIT 1`,
      [addressId, customerId]
    );
    if (!existing.length) {
      return res.status(404).json({ message: 'Alamat customer tidak ditemukan' });
    }

    const target = existing[0];
    await connection.beginTransaction();

    await connection.query(
      `UPDATE mst_customer_addresses SET is_primary = 0 WHERE customer_id = ?`,
      [customerId]
    );

    await connection.query(
      `UPDATE mst_customer_addresses SET is_primary = 1 WHERE id = ?`,
      [addressId]
    );

    await connection.query(
      `UPDATE mst_customers
       SET address = ?, province_id = ?, regency_id = ?, district_id = ?, village_id = ?,
           house_number = ?, street_detail = ?, address_note = ?, updated_at = CURRENT_TIMESTAMP(0)
       WHERE id = ?`,
      [
        target.address,
        target.province_id,
        target.regency_id,
        target.district_id,
        target.village_id,
        target.house_number,
        target.street_detail,
        target.address_note,
        customerId,
      ]
    );

    await connection.commit();

    return res.json({ message: 'Alamat utama berhasil diubah', primary_address_id: addressId });
  } catch (error) {
    await connection.rollback();
    console.error('[posCustomers/setPrimaryPosCustomerAddress]', error.message);
    return res.status(500).json({ message: 'Gagal mengubah alamat utama' });
  } finally {
    connection.release();
  }
};

export const deletePosCustomerAddress = async (req, res) => {
  const connection = await cleanoxPool.getConnection();
  try {
    const customerId = Number(req.params.id);
    const addressId = Number(req.params.addressId);
    if (!customerId || !addressId) {
      return res.status(400).json({ message: 'ID customer atau ID alamat tidak valid' });
    }

    const [existing] = await connection.query(
      `SELECT id, is_primary FROM mst_customer_addresses WHERE id = ? AND customer_id = ? AND is_active = 1 LIMIT 1`,
      [addressId, customerId]
    );
    if (!existing.length) {
      return res.status(404).json({ message: 'Alamat customer tidak ditemukan' });
    }

    const wasPrimary = Boolean(existing[0].is_primary);

    await connection.beginTransaction();

    await connection.query(
      `UPDATE mst_customer_addresses SET is_active = 0, is_primary = 0 WHERE id = ?`,
      [addressId]
    );

    if (wasPrimary) {
      const [nextRows] = await connection.query(
        `SELECT * FROM mst_customer_addresses WHERE customer_id = ? AND is_active = 1 ORDER BY id ASC LIMIT 1`,
        [customerId]
      );
      if (nextRows.length) {
        const nextAddr = nextRows[0];
        await connection.query(
          `UPDATE mst_customer_addresses SET is_primary = 1 WHERE id = ?`,
          [nextAddr.id]
        );
        await connection.query(
          `UPDATE mst_customers
           SET address = ?, province_id = ?, regency_id = ?, district_id = ?, village_id = ?,
               house_number = ?, street_detail = ?, address_note = ?, updated_at = CURRENT_TIMESTAMP(0)
           WHERE id = ?`,
          [
            nextAddr.address,
            nextAddr.province_id,
            nextAddr.regency_id,
            nextAddr.district_id,
            nextAddr.village_id,
            nextAddr.house_number,
            nextAddr.street_detail,
            nextAddr.address_note,
            customerId,
          ]
        );
      }
    }

    await connection.commit();
    return res.json({ message: 'Alamat berhasil dihapus' });
  } catch (error) {
    await connection.rollback();
    console.error('[posCustomers/deletePosCustomerAddress]', error.message);
    return res.status(500).json({ message: 'Gagal menghapus alamat customer' });
  } finally {
    connection.release();
  }
};


const MYWASCHEN_UNAVAILABLE_MESSAGE = 'Data MyWaschen tidak dapat diakses';

export const searchMyWaschenCustomersHandler = async (req, res) => {
  try {
    const found = await searchMyWaschenCustomers(req.query?.q);
    const linkedTo = new Map();
    if (found.length) {
      const [linkedRows] = await cleanoxPool.query(
        `SELECT id, name, mywaschen_customer_id FROM mst_customers WHERE mywaschen_customer_id IN (?)`,
        [found.map((customer) => customer.id)]
      );
      linkedRows.forEach((row) =>
        linkedTo.set(Number(row.mywaschen_customer_id), { id: row.id, name: row.name })
      );
    }
    return res.json({
      customers: found.map((customer) => ({ ...customer, linked_to: linkedTo.get(customer.id) || null })),
    });
  } catch (error) {
    console.error('[posCustomers/searchMyWaschenCustomers]', error.message);
    return res.status(502).json({ message: MYWASCHEN_UNAVAILABLE_MESSAGE });
  }
};

export const getPosCustomerMyWaschenLink = async (req, res) => {
  const customerId = Number(req.params.id);
  if (!customerId) {
    return res.status(400).json({ message: 'ID customer tidak valid' });
  }
  try {
    const [[link]] = await cleanoxPool.query(
      `SELECT mywaschen_customer_id, mywaschen_linked_at FROM mst_customers WHERE id = ? LIMIT 1`,
      [customerId]
    );
    if (!link) {
      return res.status(404).json({ message: 'Customer tidak ditemukan' });
    }
    if (link.mywaschen_customer_id == null) {
      return res.json({ linked: false });
    }
    const myWaschenCustomer = await getMyWaschenCustomer(link.mywaschen_customer_id);
    return res.json({
      linked: true,
      found: Boolean(myWaschenCustomer),
      mywaschen_customer_id: Number(link.mywaschen_customer_id),
      linked_at: link.mywaschen_linked_at,
      name: myWaschenCustomer?.name || null,
      phone_masked: maskPhoneNumber(myWaschenCustomer?.phone),
      member_balance: myWaschenCustomer ? await getMemberWalletBalance(myWaschenCustomer) : null,
    });
  } catch (error) {
    console.error('[posCustomers/getPosCustomerMyWaschenLink]', error.message);
    return res.status(502).json({ message: MYWASCHEN_UNAVAILABLE_MESSAGE });
  }
};

export const linkPosCustomerToMyWaschen = async (req, res) => {
  const customerId = Number(req.params.id);
  const myWaschenCustomerId = Number(req.body?.mywaschen_customer_id);
  if (!customerId || !myWaschenCustomerId) {
    return res.status(400).json({ message: 'ID customer tidak valid' });
  }
  try {
    const myWaschenCustomer = await getMyWaschenCustomer(myWaschenCustomerId);
    if (!myWaschenCustomer) {
      return res.status(404).json({ message: 'Customer MyWaschen tidak ditemukan' });
    }
    const [result] = await cleanoxPool.query(
      `UPDATE mst_customers
       SET mywaschen_customer_id = ?, mywaschen_linked_by = ?, mywaschen_linked_at = NOW()
       WHERE id = ? AND mywaschen_customer_id IS NULL`,
      [myWaschenCustomerId, req.user?.id || null, customerId]
    );
    if (result.affectedRows === 0) {
      const [[existing]] = await cleanoxPool.query(`SELECT id FROM mst_customers WHERE id = ? LIMIT 1`, [customerId]);
      return existing
        ? res.status(409).json({ message: 'Customer ini sudah terhubung. Putuskan hubungan lama terlebih dahulu' })
        : res.status(404).json({ message: 'Customer tidak ditemukan' });
    }
    return res.json({ message: 'Customer dihubungkan ke MyWaschen' });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      const [[owner]] = await cleanoxPool.query(
        `SELECT name FROM mst_customers WHERE mywaschen_customer_id = ? LIMIT 1`,
        [myWaschenCustomerId]
      );
      return res.status(409).json({
        message: `Customer MyWaschen ini sudah terhubung ke ${owner?.name || 'customer lain'}`,
      });
    }
    console.error('[posCustomers/linkPosCustomerToMyWaschen]', error.message);
    return res.status(500).json({ message: 'Gagal menghubungkan customer ke MyWaschen' });
  }
};

export const unlinkPosCustomerFromMyWaschen = async (req, res) => {
  const customerId = Number(req.params.id);
  if (!customerId) {
    return res.status(400).json({ message: 'ID customer tidak valid' });
  }
  try {
    const [result] = await cleanoxPool.query(
      `UPDATE mst_customers
       SET mywaschen_customer_id = NULL, mywaschen_linked_by = NULL, mywaschen_linked_at = NULL
       WHERE id = ?`,
      [customerId]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Customer tidak ditemukan' });
    }
    return res.json({ message: 'Hubungan MyWaschen diputuskan' });
  } catch (error) {
    console.error('[posCustomers/unlinkPosCustomerFromMyWaschen]', error.message);
    return res.status(500).json({ message: 'Gagal memutuskan hubungan MyWaschen' });
  }
};
